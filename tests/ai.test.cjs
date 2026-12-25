'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createPlanGenerator } = require('../server/ai/plan-generator')
const { configureModel } = require('../server/ai/model-client')
const { ProxyAgent } = require('undici')
const { createGenerationJobs } = require('../server/ai/generation-jobs')
const { readDraft, draftFromRules } = require('../server/ai/plan-generator')
const { dateMentions, weekdayLabel } = require('../miniprogram/lib/planner')
const { createConversationService } = require('../server/ai/conversation')

const input = { text: '周六去露营', today: '2027-01-15', planDay: '2027-01-16' }
const booking = { title: '预约营位', day: '2027-01-15', time: '18:30', steps: ['核对营位位置'], note: '' }
const activity = { title: '整理装备', day: '2027-01-16', time: '', steps: [], note: '带上照明设备' }
const draft = { title: '周末露营', kind: 'camp', day: input.planDay, tasks: [activity, booking] }
const model = { AI_BASE_URL: 'http://127.0.0.1:11434/v1/', AI_MODEL: 'test-model' }
const reply = (content, finish_reason = 'stop') =>
  Response.json({ choices: [{ finish_reason, message: { content } }] })

test('生成服务兼容 JSON 模式及文本模式，校验后输出可编辑且按日期排序的待办', async () => {
  assert.equal(configureModel({ AI_BASE_URL: 'https://example.test', AI_MODEL: 'test' }).url.pathname, '/chat/completions')
  for (const jsonMode of [true, false]) {
    const generate = createPlanGenerator({
      ...model,
      AI_JSON_MODE: jsonMode ? '1' : '0',
      AI_TOKEN_FIELD: jsonMode ? 'max_tokens' : 'max_completion_tokens',
    }, async (url, options) => {
      assert.equal(url.href, 'http://127.0.0.1:11434/v1/chat/completions')
      assert.equal(options.headers.Authorization, undefined)
      const request = JSON.parse(options.body)
      assert.equal(request.model, model.AI_MODEL)
      assert.equal(request.stream, false)
      assert.equal(request[jsonMode ? 'max_tokens' : 'max_completion_tokens'], 16384)
      assert.deepEqual(request.response_format, jsonMode ? { type: 'json_object' } : undefined)
      assert.equal(JSON.parse(request.messages[1].content).planDay, input.planDay)
      const body = JSON.stringify({ ...draft, owner: 'discarded' })
      return reply(jsonMode ? body : ['```json', body, '```'].join('\n'))
    })
    assert.deepEqual(await generate('one', input), { source: 'model', ...draft, tasks: [booking, activity] })
  }
})

test('生成服务拒绝不完整 JSON、无效日期、时间和步骤，未配置时才使用规则', async () => {
  const cases = [
    ['{', /格式/],
    [JSON.stringify({ ...draft, day: '2027-01-17' }), /日期不符/],
    [JSON.stringify({ ...draft, tasks: [{ ...booking, day: '2027-02-30' }] }), /无效/],
    [JSON.stringify({ ...draft, tasks: [{ ...booking, time: '25:00' }] }), /无效/],
    [JSON.stringify({ ...draft, tasks: [{ ...booking, steps: [123] }] }), /无效/],
  ]
  for (const [body, message] of cases) {
    const generate = createPlanGenerator(model, async () => reply(body))
    await assert.rejects(generate('one', input), message)
  }
  const rateLimited = createPlanGenerator(model, async () => new Response(null, { status: 429 }))
  await assert.rejects(rateLimited('one', input), /额度不足/)
  const rules = createPlanGenerator({}, () => assert.fail('规则生成无需模型请求'))
  assert.equal((await rules('one', input)).source, 'rules')
})

test('Responses 保留接口路径及推理强度，提取文本并在模型不可用时使用备用模型', async () => {
  const attempted = []
  const generate = createPlanGenerator({
    AI_BASE_URL: 'https://api.example.test/v1/responses',
    AI_MODEL: 'primary',
    AI_FALLBACK_MODEL: 'backup',
    AI_REASONING_EFFORT: 'xhigh',
  }, async (url, options) => {
    assert.equal(url.href, 'https://api.example.test/v1/responses')
    const body = JSON.parse(options.body)
    attempted.push(body.model)
    assert.equal(body.reasoning.effort, 'xhigh')
    assert.deepEqual(body.text.format, { type: 'json_object' })
    assert.equal(body.store, false)
    assert.equal(JSON.parse(body.input[1].content).planDay, input.planDay)
    if (body.model === 'primary') return new Response(null, { status: 503 })
    return Response.json({ status: 'completed', output: [
      { type: 'reasoning' },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(draft) }] },
    ] })
  })
  assert.deepEqual(await generate('one', input), { source: 'model', ...draft, tasks: [booking, activity] })
  assert.deepEqual(attempted, ['primary', 'backup'])
})

test('外部模型使用配置的代理，本机模型直连', async () => {
  const proxy = { AI_PROXY_URL: 'http://127.0.0.1:7897' }
  assert.equal(configureModel({ ...model, ...proxy }).dispatcher, undefined)
  let dispatcher
  const generate = createPlanGenerator({ ...model, ...proxy, AI_BASE_URL: 'https://api.example.test/v1' }, async (_, options) => {
    dispatcher = options.dispatcher
    assert.ok(dispatcher instanceof ProxyAgent)
    return reply(JSON.stringify(draft))
  })
  try {
    assert.equal((await generate('one', input)).source, 'model')
  } finally {
    await dispatcher?.close()
  }
})

test('生成任务立即返回，可由发起者查询，重复提交不会重复调用模型', async () => {
  let calls = 0
  let finish
  const jobs = createGenerationJobs(async () => {
    calls++
    return new Promise((resolve) => { finish = resolve })
  })
  const jobId = 'generation1'
  assert.deepEqual(jobs.start('one', { jobId }), { status: 'running' })
  assert.deepEqual(jobs.start('one', { jobId }), { status: 'running' })
  assert.throws(() => jobs.get('two', jobId), /重新生成/)
  assert.throws(() => jobs.start('one', { jobId: 'generation2' }), /正在生成/)
  await new Promise(setImmediate)
  assert.equal(calls, 1)
  finish(draft)
  await new Promise(setImmediate)
  assert.deepEqual(jobs.get('one', jobId), { status: 'completed', draft })
})

test('多轮对话只向发起者开放，补充信息后可继续追问，重复提交不重复请求模型', async () => {
  const history = []
  const replies = [
    { type: 'question', question: '预计哪天去？', options: ['明天', '周六', '明天', ' '.repeat(41), 12] },
    { type: 'question', question: '这次是当天往返还是过夜？' },
    { type: 'draft', draft },
  ]
  const conversation = createConversationService(model, async (_, options) => {
    history.push(JSON.parse(options.body).messages.slice(1).map(({ content }) => content))
    return reply(JSON.stringify(replies.shift()))
  })
  const start = { text: '想和朋友去湖边露营', today: input.today, conversationId: 'sessionabc', turnId: 'testturnone' }
  const initial = conversation.start('one', start)
  assert.equal(initial.status, 'running')
  assert.deepEqual(conversation.start('one', start), initial)
  assert.throws(() => conversation.get('two', start), (error) => error.status === 410)
  await new Promise(setImmediate)
  const firstQuestion = conversation.get('one', start)
  // 模型按单个问题输出时，服务端把它整理成只有一个字段的表单
  assert.equal(firstQuestion.status, 'form')
  assert.deepEqual(firstQuestion.form, {
    title: '补充一项安排',
    fields: [{ key: 'answer', label: '预计哪天去？', control: 'date', options: ['明天', '周六'], placeholder: '', optional: false }],
  })
  const next = { ...start, nextTurnId: 'testturntwo', answer: '周六' }
  const second = conversation.reply('one', next)
  assert.equal(second.status, 'running')
  assert.deepEqual(conversation.reply('one', next), second)
  assert.throws(() => conversation.reply('one', { ...next, answer: '周日' }), (error) => error.status === 409)
  assert.throws(() => conversation.reply('two', next), (error) => error.status === 410)
  await new Promise(setImmediate)
  assert.equal(conversation.get('one', start).messages.at(-1).content, '补充一项安排：这次是当天往返还是过夜？')
  const last = { ...next, turnId: next.nextTurnId, nextTurnId: 'testturnthree', answer: '当天往返，4 人' }
  conversation.reply('one', last)
  await new Promise(setImmediate)
  assert.equal(conversation.get('one', start).status, 'completed')
  assert.deepEqual(conversation.get('one', start).draft, { ...draft, source: 'model', tasks: [booking, activity] })
  assert.deepEqual(history, [
    [start.text],
    [start.text, '补充一项安排：预计哪天去？', next.answer],
    [start.text, '补充一项安排：预计哪天去？', next.answer, '补充一项安排：这次是当天往返还是过夜？', last.answer],
  ])
})

test('多轮对话的无效提问及草稿会带着原因自动重试，仍失败后可安全重试且用户消息只出现一次', async () => {
  const replies = [
    { type: 'form', fields: [] },
    { type: 'draft', draft: { ...draft, tasks: [{ ...activity, time: '25:00' }] } },
    { type: 'draft', draft },
  ]
  const sent = []
  const conversation = createConversationService(model, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    sent.push(messages.filter(({ role }) => role === 'user').map(({ content }) => content))
    return reply(JSON.stringify(replies.shift()))
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  // 第一次给出的表单没有任何字段，自动重试后给出的草稿仍然无效，这时才提示用户
  assert.match(conversation.get('one', start).message, /无效/)
  assert.equal(sent.length, 2)
  assert.match(sent[1].at(-1), /无法使用.*补充表单/)
  const retry = { ...start, nextTurnId: 'testturntwo' }
  assert.equal(conversation.retry('one', retry).status, 'running')
  assert.equal(conversation.retry('one', retry).status, 'running')
  await new Promise(setImmediate)
  const result = conversation.get('one', start)
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.draft, { ...draft, source: 'model', tasks: [booking, activity] })
  assert.deepEqual(sent[2], [start.text])
  assert.deepEqual(result.messages.filter(({ role }) => role === 'user'), [{ role: 'user', content: start.text }])
})

test('相对日期由程序换算后告知模型，最多追问六次后要求直接给出草稿', async () => {
  const systems = []
  const questions = ['在杭州过夜吗？', '几个人一起去？', '怎么出行？', '住在哪个区域？', '要订餐厅吗？', '带老人一起吗？']
  const conversation = createConversationService(model, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    systems.push(messages[0].content)
    const asked = messages.filter(({ role }) => role === 'assistant').length
    // 模型先连续提问，程序允许六次，之后才给出草稿
    return reply(JSON.stringify(asked < 6
      ? { type: 'question', question: questions[asked], options: ['选项一', '选项二'] }
      : { type: 'draft', draft }))
  })
  const start = { text: '周六带爸妈去杭州，预算 1000 元', today: '2027-01-15', conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  assert.match(systems[0], /today=2027-01-15（星期五）/)
  assert.match(systems[0], /「周六」是 2027-01-16/)
  assert.doesNotMatch(systems[0], /「1000」/)
  assert.doesNotMatch(systems[0], /追问次数已用完/)
  // 还没有草稿时不能提交修改意见
  assert.throws(() => conversation.revise('one', { ...start, nextTurnId: 'testturnnine', text: '改一下' }), (error) => error.status === 409)
  conversation.reply('one', { ...start, nextTurnId: 'testturntwo', answer: '下周三回来' })
  await new Promise(setImmediate)
  // 今天是周五，下周三指下一周的周三
  assert.match(systems[1], /「周六」是 2027-01-16.*「下周三」是 2027-01-20/)
  assert.doesNotMatch(systems[1], /追问次数已用完/)
  let from = 'testturntwo'
  // 前五个回答之后仍可继续提问，第六个回答之后要求直接给出草稿
  for (const [index, answer] of ['4', '高铁', '西湖附近', '需要', '是'].entries()) {
    conversation.reply('one', { ...start, turnId: from, nextTurnId: 'testturn000' + (index + 3), answer })
    await new Promise(setImmediate)
    from = 'testturn000' + (index + 3)
    if (index < 4) assert.doesNotMatch(systems[index + 2], /追问次数已用完/)
    else assert.match(systems[index + 2], /追问次数已用完/)
  }
  assert.equal(conversation.get('one', start).status, 'completed')
})

test('出行草稿先查询目的地天气，再带着天气重新生成', async () => {
  const systems = []
  const weatherCalls = []
  const conversation = createConversationService(model, async (url, options) => {
    if (String(url).includes('open-meteo.com')) {
      weatherCalls.push(String(url))
      return Response.json(String(url).includes('geocoding')
        ? { results: [{ name: '深圳市', latitude: 22.5455, longitude: 114.0683 }] }
        : { daily: { time: ['2027-01-16', '2027-01-17'], weather_code: [2, 61], temperature_2m_max: [24.1, 21.4], temperature_2m_min: [17.6, 16.2], precipitation_probability_max: [20, 85], wind_speed_10m_max: [12.3, 22.1] } })
    }
    systems.push(JSON.parse(options.body).messages[0].content)
    return reply(JSON.stringify({ type: 'draft', trip: { city: '深圳', from: '2027-01-16', to: '2027-01-17' }, draft }))
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  assert.equal(conversation.get('one', start).status, 'completed')
  // 第一次生成时还没有天气，查到之后带着天气重新生成了一次
  assert.equal(systems.length, 2)
  assert.doesNotMatch(systems[0], /目的地天气预报/)
  // 天气接口返回的日期带前导零，原样交给模型
  assert.match(systems[1], /目的地天气预报（来自天气接口，可以直接采用）：深圳 01月16日 多云 18~24℃，降水概率 20%，最大风速 12km\/h；01月17日 小雨 16~21℃，降水概率 85%，最大风速 22km\/h/)
  assert.match(weatherCalls[0], /name=%E6%B7%B1%E5%9C%B3&count=1&language=zh$/)
  assert.match(weatherCalls[1], /start_date=2027-01-16&end_date=2027-01-17/)
})

test('提问时说明的出行信息只查询一次天气，之后的请求都带上天气', async () => {
  const systems = []
  let weatherCalls = 0
  const trip = { city: '深圳', from: '2027-01-16', to: '2027-01-17' }
  const conversation = createConversationService(model, async (url, options) => {
    if (String(url).includes('open-meteo.com')) {
      weatherCalls++
      return Response.json(String(url).includes('geocoding')
        ? { results: [{ latitude: 22.5, longitude: 114 }] }
        : { daily: { time: ['2027-01-16'], weather_code: [0], temperature_2m_max: [25], temperature_2m_min: [18] } })
    }
    systems.push(JSON.parse(options.body).messages[0].content)
    return reply(JSON.stringify(systems.length === 1
      ? { type: 'question', trip, question: '在杭州过夜吗？', options: ['当天往返', '住一晚'] }
      : { type: 'draft', trip, draft }))
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  // 提问时已经查到天气，提问本身不需要重新生成
  assert.equal(conversation.get('one', start).status, 'form')
  assert.equal(systems.length, 1)
  conversation.reply('one', { ...start, nextTurnId: 'testturntwo', answer: '当天往返' })
  await new Promise(setImmediate)
  assert.equal(conversation.get('one', start).status, 'completed')
  assert.equal(systems.length, 2)
  assert.match(systems[1], /深圳 01月16日 晴 18~25℃$/)
  assert.equal(weatherCalls, 2)
})

test('出行日期超出预报范围或天气接口不可用时照常生成草稿', async () => {
  const run = async (trip, weather) => {
    let modelCalls = 0
    let weatherCalls = 0
    const conversation = createConversationService(model, async (url) => {
      if (String(url).includes('open-meteo.com')) {
        weatherCalls++
        return weather()
      }
      modelCalls++
      return reply(JSON.stringify({ type: 'draft', trip, draft }))
    })
    const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
    conversation.start('one', start)
    await new Promise(setImmediate)
    return { ...conversation.get('one', start), modelCalls, weatherCalls }
  }
  // 出行日期在 40 天后，超出 16 天的预报范围，不请求天气接口
  const far = await run({ city: '深圳', from: '2027-02-24', to: '2027-02-25' }, () => new Response(null, { status: 500 }))
  assert.equal(far.status, 'completed')
  assert.equal(far.weatherCalls, 0)
  assert.equal(far.modelCalls, 1)
  // 接口出错或查不到城市时不反复请求，草稿照常生成
  const broken = await run({ city: '深圳', from: '2027-01-16', to: '2027-01-17' }, () => new Response(null, { status: 500 }))
  assert.equal(broken.status, 'completed')
  assert.equal(broken.weatherCalls, 1)
  assert.equal(broken.modelCalls, 1)
  const unknown = await run({ city: '亚特兰蒂斯', from: '2027-01-16', to: '2027-01-17' }, () => Response.json({}))
  assert.equal(unknown.status, 'completed')
  // 第一次查不到时去掉前两个字再查一次，仍然查不到就放弃
  assert.equal(unknown.weatherCalls, 2)
})

test('补充表单按情况由模型决定，服务端校验字段；表单里的目的地和日期用于查询天气', async () => {
  const systems = []
  const sent = []
  const weatherCalls = []
  const messy = {
    type: 'form',
    title: '补充出行信息',
    fields: [
      { key: 'destination', label: '想去哪里玩？', control: 'select', options: ['湖南衡山', '深圳', '深圳', '杭州西湖'], placeholder: '也可以自己输入' },
      { label: '出发日期' },
      { key: 'people', label: '几个人一起去？', control: 'number', optional: true },
      { key: 'note', label: '还有什么要求？', control: 'select', options: ['只给一个选项'] },
      { key: 'Destination', label: '住宿有要求吗？', control: 'select', options: ['住市区', '住景区'] },
    ],
  }
  const replies = [
    { ...messy, fields: [...messy.fields, { label: '多余的问题' }, { label: '多余的问题' }] },
    messy,
    messy,
    { type: 'form', title: '补充交通方式', fields: [{ key: 'transport', label: '怎么出行？', control: 'options', options: ['高铁', '自驾'] }] },
    { type: 'draft', draft },
  ]
  const conversation = createConversationService(model, async (url, options) => {
    if (String(url).includes('open-meteo.com')) {
      weatherCalls.push(String(url))
      const geocoding = String(url).includes('geocoding')
      return Response.json(!geocoding ? { daily: { time: ['2027-01-16'], weather_code: [61], temperature_2m_max: [10], temperature_2m_min: [4], precipitation_probability_max: [80] } }
        : new URL(String(url)).searchParams.get('name') === '衡山' ? { results: [{ latitude: 27.25, longitude: 112.67 }] } : {})
    }
    const messages = JSON.parse(options.body).messages
    systems.push(messages[0].content)
    sent.push(messages.filter(({ role }) => role === 'user').map(({ content }) => content))
    return reply(JSON.stringify(replies[systems.length - 1]))
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  // 第一次给出的表单超过六个字段，带着原因自动重试后才得到可用的表单
  assert.equal(systems.length, 2)
  assert.match(sent[1].at(-1), /无法使用.*补充表单/)
  const first = conversation.get('one', start)
  assert.equal(first.status, 'form')
  // 重复的选项去掉，只有一个选项的点选改成自己输入；缺失的字段名按提问内容补齐，控件类型由服务端推断
  assert.deepEqual(first.form, {
    title: '补充出行信息',
    fields: [
      { key: 'destination', label: '想去哪里玩？', control: 'select', options: ['湖南衡山', '深圳', '杭州西湖'], placeholder: '也可以自己输入', optional: false },
      { key: 'startDate', label: '出发日期', control: 'date', options: [], placeholder: '', optional: false },
      { key: 'people', label: '几个人一起去？', control: 'number', options: [], placeholder: '', optional: true },
      { key: 'note', label: '还有什么要求？', control: 'input', options: ['只给一个选项'], placeholder: '', optional: false },
      { key: 'field5', label: '住宿有要求吗？', control: 'select', options: ['住市区', '住景区'], placeholder: '', optional: false },
    ],
  })
  assert.equal(first.messages.at(-1).content, '补充出行信息：想去哪里玩？、出发日期、几个人一起去？、还有什么要求？、住宿有要求吗？')
  conversation.reply('one', {
    ...start, nextTurnId: 'testturntwo', answer: '想去哪里玩：湖南衡山；出发日期：2027-01-16',
    fields: { destination: '湖南衡山', startDate: '2027-01-16' },
  })
  await new Promise(setImmediate)
  // 提交表单后先查好天气：带省份的地点查不到时去掉省份再查
  // 天气代码 61 表示小雨
  assert.match(systems[2], /衡山 01月16日 小雨 4~10℃，降水概率 80%$/)
  assert.deepEqual(weatherCalls.map((url) => new URL(url).searchParams.get('name')), ['湖南衡山', '衡山', null])
  // 模型重复了上一张表单时带着原因自动重试，得到新的表单
  const second = conversation.get('one', start)
  assert.equal(second.status, 'form')
  assert.equal(second.form.title, '补充交通方式')
  assert.match(sent[3].at(-1), /无法使用.*重复/)
  conversation.reply('one', { ...start, turnId: 'testturntwo', nextTurnId: 'testturnthree', answer: '怎么出行：高铁' })
  await new Promise(setImmediate)
  assert.equal(conversation.get('one', start).status, 'completed')
})

test('模型输出不是合法 JSON 时自动重试一次，重试提示只发给模型', async () => {
  const sent = []
  const replies = ['{', JSON.stringify({ type: 'draft', draft })]
  const conversation = createConversationService(model, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    sent.push(messages.filter(({ role }) => role === 'user').map(({ content }) => content))
    return reply(replies.shift())
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  const result = conversation.get('one', start)
  assert.equal(result.status, 'completed')
  assert.match(sent[1].at(-1), /无法使用.*格式有误/)
  assert.deepEqual(result.messages.map(({ role, content }) => [role, content]), [
    ['user', start.text],
    ['assistant', '待办整理好了。你可以先检查和编辑，再创建计划。'],
  ])
})

test('早于今天的待办改为今天，超过 30 项时只保留前 30 项', () => {
  const many = Array.from({ length: 32 }, (_, i) => ({ ...activity, title: '待办' + i }))
  const result = readDraft({ ...draft, tasks: [{ ...booking, day: '2027-01-14' }, ...many] }, { today: '2027-01-15', planDay: '2027-01-16' })
  assert.equal(result.tasks.length, 30)
  assert.deepEqual(result.tasks[0], { ...booking, day: '2027-01-15' })
  assert.deepEqual(result.tasks.slice(1).map(({ title }) => title), many.slice(0, 29).map(({ title }) => title))
})

test('草稿确认后按修改意见重新生成，以用户当前看到的草稿为基础', async () => {
  const sent = []
  const replies = [draft, { ...draft, title: '周末露营（精简）', tasks: [booking] }]
  const conversation = createConversationService(model, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    sent.push(messages.map(({ role, content }) => ({ role, content })))
    return reply(JSON.stringify({ type: 'draft', draft: replies.shift() }))
  })
  const start = { ...input, conversationId: 'sessionabc', turnId: 'testturnone' }
  conversation.start('one', start)
  await new Promise(setImmediate)
  const revise = { ...start, nextTurnId: 'testturntwo', text: '只保留出发前的准备', draft: { ...draft, title: '家庭露营' } }
  conversation.revise('one', revise)
  assert.equal(conversation.revise('one', revise).status, 'running')
  await new Promise(setImmediate)
  const result = conversation.get('one', start)
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.draft, { ...draft, title: '周末露营（精简）', tasks: [booking], source: 'model' })
  // 模型依次看到之前的对话、用户改过的草稿和修改意见；修改意见在对话记录里只出现一次
  assert.equal(JSON.parse(sent[1][3].content).draft.title, '家庭露营')
  assert.deepEqual(sent[1][4], { role: 'user', content: revise.text })
  assert.deepEqual(result.messages[2], { role: 'assistant', content: sent[1][3].content, internal: true })
  assert.equal(result.messages.filter(({ content }) => content === revise.text).length, 1)
})

test('日期清单按今天换算每个日期说法，时间段和数量范围不算日期', () => {
  const today = '2027-01-15'
  assert.equal(weekdayLabel(today), '星期五')
  assert.deepEqual(dateMentions('周六带爸妈去杭州，预算 1000 元', today), [{ token: '周六', day: '2027-01-16' }])
  assert.deepEqual(dateMentions('明天出发，周日回', today), [
    { token: '明天', day: '2027-01-16' },
    { token: '周日', day: '2027-01-17' },
  ])
  assert.deepEqual(dateMentions('下午3-4点出发，玩2-3天，10-20人', today), [])
  assert.deepEqual(dateMentions('12月28日考试，下周三前报名', today), [
    { token: '12月28日', day: '2027-12-28' },
    { token: '下周三', day: '2027-01-20' },
  ])
})
