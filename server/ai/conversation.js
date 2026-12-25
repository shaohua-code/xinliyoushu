'use strict'

const { date, Notice, kinds } = require('../services/plan-service')
const { planHints, dateMentions, weekdayLabel } = require('../../miniprogram/lib/planner')
const { complete, configureModel, ModelError, OutputError } = require('./model-client')
const { readDraft, draftFromRules } = require('./plan-generator')
const { createWeatherLookup } = require('./weather')
const { planningGuide, starter, preview, checkDetails } = require('./planning')
const { createPersistentConversations } = require('../db/conversations')

const lifetime = 30 * 60_000
const conversationLimit = 100
const questionLimit = 6
const attemptLimit = 2
const fieldLimit = 6
const optionLimit = 8
const kindNames = {
  trip: '出行游玩',
  camp: '露营野餐',
  home: '家务和家庭事务',
  school: '孩子上学',
  party: '聚会和宴请',
  other: '其他',
}
const instructions = [
  '你是家庭计划小程序里的中文待办计划助手，把用户的想法整理成详细、可以照着执行的待办，计划可以分享给家人一起认领。',
  '【补充信息】',
  '先根据完整对话判断：现有的信息是否足以生成一份具体的安排。信息太少、只能写出笼统的待办时，先请用户补充；用户表示可以直接生成时立即生成。',
  '需要补充时输出一张表单：{"type":"form","title":"补充出行信息","fields":[{"key":"destination","label":"想去哪里玩？","control":"select","options":["湖南衡山","深圳","杭州西湖"],"placeholder":"也可以自己输入"}]}。小程序会把每个字段渲染成对应的控件，用户一次填完。',
  '把需要的字段放在同一张表单里一次问完，通常 3 到 5 个字段，最多 6 个，只放会实质改变待办的信息。用户已经说明、明确交给你决定或回答「还没定」的不要再问，按常见做法处理并在备注里说明。',
  '根据要问的内容为每个字段选择 control：目的地、出行方式、同行人、玩法偏好等有常见选项的用 select，并在 options 里给出 3 到 6 个具体、贴切的推荐，例如用户说想出去玩，就推荐几个适合的目的地，用户也可以自己输入；具体日期用 date；几点集合用 time；人数、预算、天数等数字用 number；没有合适选项的开放问题用 input。日期和数字类字段也可以附上快捷选项，例如 ["明天","周六","还没定"]。',
  'key 用含义对应的英文标识：目的地 destination，出发日期 startDate，返回日期 endDate，天数 days，预算 budget，人数 people，其他字段自取相近的英文名。label 用一句简短的生活化提问，placeholder 提示可以自己输入什么；选填的字段加上 "optional":true。',
  '【生成草稿】',
  '信息足够或用户表示可以直接生成时，输出 {"type":"draft","draft":{"title":"计划名","kind":"other","day":"YYYY-MM-DD","tasks":[{"title":"待办名","day":"YYYY-MM-DD","time":"","steps":["执行步骤"],"note":""}]}}。',
  '先想清楚这件事从准备到结束要做哪些事，再按日期和时间顺序列成一份完整的计划，不要只列几条笼统的待办。简单事项 5 到 8 项；出行、婚礼这类需要多方准备的事情 12 到 30 项。',
  '每项待办都要具体到可以照着做。标题用动词开头，写清对象和地点，例如「9:30 地铁前往世界之窗」而不是「去景点玩」。步骤写 3 到 6 条，每条一句话，写清在哪里做、怎么做、大约多久或花多少钱，例如「在景区官方公众号预约 10:00 的免费名额」。备注写这项的补充信息，如推荐选择和理由、费用明细、需要核实的事项、备选方案。',
  '出行类计划按天安排：每天的上午、下午、晚上分别去哪、怎么去、在哪吃、大约花多少，各列成待办；另外列出准备物品、分项预算、住宿建议（推荐住在哪个区域、什么类型的住宿及大致价位）、出发前要核实的事项。推荐去处和路线时写出具体名称和推荐理由。门票、开放时间、预约情况等可能变化的信息注明「出发前核实」。',
  '系统提示给出目的地天气时，按天气安排室内外行程、准备物品和下雨时的备选，并把天气写进相关待办的备注。没有给出天气时不要编造，在待办里提醒出发前查看天气。',
  '多人协作时为适合分工的任务提供 assignee。保持标题简短，程序会添加负责人前缀。',
  '预算按实际分项估算并写明总额。用户给了预算时按预算分配，在备注里说明各项大约占多少。',
  '对话里明确了一次出行的目的地城市和出发、返回日期时，在输出草稿的 JSON 对象里加上 "trip":{"city":"城市名","from":"YYYY-MM-DD","to":"YYYY-MM-DD"}（当天往返时两者相同），程序会据此查询当地天气。不涉及出行或日期还没定时省略。',
  '对话里内容为 {"type":"draft",...} 的助手消息是你之前给出的草稿。用户在草稿之后提出修改意见时，输出按意见修改后的完整草稿，没有被提到的待办保持不变。',
  '计划分类：' + kinds.map((kind) => kind + ' ' + kindNames[kind]).join('，') + '。',
  '按用户的安排生成计划，使用 today 解释相对日期；下方列出的日期已由程序换算，必须直接采用。计划和待办日期不得早于 today。时间用 HH:MM，按行程给出合理的时间，确实无法判断时留空。',
  '日期还没定且用户允许先列待办时，按今天列准备事项，并加上确认活动日期的待办。',
  '最多 30 项待办。计划名最多 60 字，待办名最多 80 字，备注最多 1200 字。每步最多 280 字，步骤加换行共不超过 900 字。',
  planningGuide,
  '只输出一个 JSON 对象，不要 Markdown 或额外解释。',
].join('\n')

function readId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9]{8,40}$/.test(id)) throw new Notice('对话编号无效，请重新开始')
  return id
}

function readText(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 600) throw new Notice('请输入 1 至 600 字的内容')
  return text
}

// 字段名用小写字母开头的英文标识，允许驼峰写法，例如 startDate
const fieldKey = /^[a-z][a-zA-Z0-9]{0,19}$/

// 读取小程序随回答提交的表单字段：字段名与表单保持一致，值是不长的文本
function readFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const entries = Object.entries(value).slice(0, 12)
    .map(([key, field]) => [key.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20), String(field ?? '').trim().slice(0, 200)])
  return Object.fromEntries(entries.filter(([key, field]) => fieldKey.test(key) && field))
}

function ruleResponse({ messages, today }) {
  const answers = messages.filter((message) => message.role === 'user').map((message) => message.content)
  const text = answers.join('，')
  const hints = planHints(text, today)
  const planDay = answers.map((answer) => planHints(answer, today).day).filter(Boolean).at(-1) || hints.day
  if (!planDay && answers.length === 1) return {
    type: 'question',
    question: '预计哪天做这件事？',
    control: 'date',
    options: ['明天', '周六', '暂时没定'],
  }
  const mode = ['过夜露营', '当天往返', '公共交通', '自驾', '外出聚餐', '在家做饭']
    .find((option) => text.includes(option)) || ''
  return {
    type: 'draft',
    draft: draftFromRules({
      text, today, planDay: planDay || today, count: hints.count, budget: hints.budget, mode,
    }),
  }
}

const fieldControls = new Set(['date', 'time', 'select', 'options', 'number', 'input', 'duration'])

// 校验表单里的一个字段：标签、控件类型、选项和提示都要能直接渲染
function readField(raw, index) {
  const label = typeof raw?.label === 'string' ? raw.label.trim() : ''
  if (!label || label.length > 60 || /[\r\n]/.test(label))
    throw new OutputError('AI 没能给出有效的补充表单，请重试这一步')
  const options = Array.isArray(raw.options)
    ? [...new Set(raw.options.map((option) =>
      typeof option === 'string' ? option.trim() : '',
    ).filter((option) => option && option.length <= 40 && !/[\r\n]/.test(option)))].slice(0, optionLimit)
    : []
  let control = fieldControls.has(raw.control) ? raw.control : ''
  if (raw.key === 'days' || /玩几天|行程天数/.test(label)) control = 'duration'
  if (!control) {
    // 模型没有指定控件时，按提问内容推断
    if (/日期|哪天|几号|什么时候/.test(label)) control = 'date'
    else if (/几点|具体时间|时间/.test(label)) control = 'time'
    else if (options.length) control = 'options'
    else if (/几人|人数|多少人|预算|金额|花费|天数|几天/.test(label)) control = 'number'
    else control = 'input'
  }
  // 点选控件至少要有两个选项，否则改成自己输入
  if ((control === 'select' || control === 'options') && options.length < 2) control = 'input'
  return {
    key: typeof raw.key === 'string' && fieldKey.test(raw.key) && !(raw.key in Object.prototype) ? raw.key : 'field' + (index + 1),
    label,
    control,
    options,
    placeholder: typeof raw.placeholder === 'string' ? raw.placeholder.trim().slice(0, 60) : '',
    optional: raw.optional === true,
  }
}

// 读取模型给出的补充表单；模型按单个问题输出时也转成一个字段的表单
function readForm(response) {
  const legacy = response.type === 'question'
  const list = legacy
    ? [{ key: 'answer', label: response.question, control: response.control, options: response.options, placeholder: response.placeholder }]
    : response.fields
  if (!Array.isArray(list) || list.length < 1 || list.length > fieldLimit)
    throw new OutputError('AI 没能给出有效的补充表单，请重试这一步')
  const keys = new Set()
  const fields = list.map((raw, index) => {
    const field = readField(raw, index)
    // 模型没有给出字段名时，按提问内容归到约定的字段名，便于识别出行信息
    if (/^field\d+$/.test(field.key)) {
      if (/出发|去程|开始/.test(field.label)) field.key = 'startDate'
      else if (/返回|返程|回程|结束/.test(field.label)) field.key = 'endDate'
      else if (/目的地|去哪|城市|地点/.test(field.label)) field.key = 'destination'
    }
    // 同名字段加上序号，避免回答互相覆盖
    if (keys.has(field.key)) field.key += index
    keys.add(field.key)
    return field
  })
  const title = typeof response.title === 'string' ? response.title.trim().slice(0, 40) : ''
  return { title: title || '补充一项安排', fields }
}

// 两个日期之间相差的天数
const daysBetween = (from, to) =>
  Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000)
// 某个日期往后推 n 天
const plusDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10)

// 读取出行信息：目的地和起止日期都有效时才返回
function readTrip(value, today) {
  const city = typeof value?.city === 'string' ? value.city.trim().slice(0, 40) : ''
  if (!city) return null
  try {
    const from = date(value.from)
    const to = date(value.to)
    // 已经过去的出发日期按今天处理
    return to < from || to < today ? null : { city, from: from < today ? today : from, to }
  } catch (error) {
    if (error instanceof Notice) return null
    throw error
  }
}

// 从用户填写的表单字段里找出行信息：有目的地和出发日期即可；返回日期缺失时按天数推算，没有天数按当天往返
function tripFromFields(fields, today) {
  if (!fields?.destination || !fields.startDate) return null
  const days = Number(fields.days)
  if (!readTrip({ city: fields.destination, from: fields.startDate, to: fields.startDate }, today)) return null
  const end = fields.endDate || (Number.isInteger(days) && days > 0 && days <= 30 ? plusDays(fields.startDate, days - 1) : fields.startDate)
  return readTrip({ city: fields.destination, from: fields.startDate, to: end }, today)
}

// 把用户消息里的「周六」「明天」等说法换算成具体日期，拼成一句话交给模型
function dateNotes(messages, today) {
  const notes = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const { token, day } of dateMentions(message.content, today)) {
      // 用户直接写了具体日期时不需要再解释
      if (token === day) continue
      const note = '「' + token + '」是 ' + day
      if (!notes.includes(note)) notes.push(note)
    }
  }
  return notes.join('，')
}

// 组装系统提示：固定规则、今天的信息、换算好的日期和天气，以及追问次数用完时的提醒
function systemContent({ today, messages, weather, fields }, search) {
  const notes = dateNotes(messages, today)
  const asked = messages.filter((message) => message.role === 'assistant' && !message.internal).length
  let content = instructions + '\ntoday=' + today + '（' + weekdayLabel(today) + '）'
  if (Object.keys(fields).length) content += '\n已填写的用户数据（以最新修改为准）：' + JSON.stringify(fields)
  if (!search) content += '\n没有提供通用搜索工具，不能声称已联网检索。'
  if (notes) content += '\n用户提到的日期已由程序换算，必须直接采用：' + notes
  if (weather?.summary)
    content += '\n目的地天气预报（来自天气接口，可以直接采用）：' + weather.city + ' ' + weather.summary
  if (asked >= questionLimit)
    content += '\n追问次数已用完，这次必须直接输出 draft。还缺少的信息按常见做法处理，并把采用的做法写进相关待办的备注。'
  return content
}

function createConversationService(env = process.env, fetchImpl = fetch, pool) {
  const config = configureModel(env)
  const lookupWeather = createWeatherLookup(fetchImpl)
  const conversations = new Map()
  const runningUsers = new Set()
  const key = (userId, id) => userId + ':' + readId(id)
  const snapshot = ({ id, turn, messages, events }) => ({
    ...turn.result,
    conversationId: id,
    turnId: turn.id,
    startedAt: turn.startedAt,
    messages: messages.slice(),
    events: events.slice(),
  })

  function find(userId, conversationId) {
    const conversation = conversations.get(key(userId, conversationId))
    if (!conversation || conversation.expiresAt <= Date.now())
      throw new ModelError('对话已失效，请重新开始', 410)
    return conversation
  }

  function checkIdle(userId) {
    if (runningUsers.has(userId)) throw new ModelError('AI 正在处理你的另一条消息，请稍后重试', 429)
  }

  // 出行信息明确后查询当地天气，结果在之后的每次请求里带给模型；返回这次是否新查到了可用的天气
  async function findWeather(conversation, response, log) {
    const trip = readTrip(response?.trip, conversation.today) || tripFromFields(conversation.fields, conversation.today)
    if (!trip) return false
    const key = [trip.city, trip.from, trip.to].join('|')
    if (conversation.weather?.key === key) return false
    // 预报只覆盖未来 16 天，超出范围的日期不请求接口
    const outside = daysBetween(conversation.today, trip.from) > 15
    if (!outside) log('weather', '正在查询' + trip.city + '天气', 'Open-Meteo · ' + trip.from + ' 至 ' + trip.to)
    const end = plusDays(conversation.today, 15)
    const summary = outside ? '' : await lookupWeather({ ...trip, to: trip.to > end ? end : trip.to }, config.dispatcher)
    conversation.weather = { key, city: trip.city, summary }
    log('weather', summary ? trip.city + '天气预报' : '暂无可用预报',
      summary || (outside ? '出发日期超出预报范围，临行前再确认' : '天气查询未返回结果，临行前再确认'))
    return !!summary
  }

  // 请求模型；模型给出的内容无法使用时，把原因告诉它再试一次
  async function askModel(conversation, accept, log, update) {
    const history = conversation.messages.filter((message) => message.content).map(({ role, content }) => ({ role, content }))
    let feedback = ''
    let attempts = 0
    let refreshed = false
    let streamed = false
    let nextPreview = 0
    const report = (event) => {
      if (event.type === 'text') {
        streamed = true
        if (Date.now() < nextPreview && !event.text.endsWith('"')) return
        nextPreview = Date.now() + 150
        const partial = preview(event.text)
        const prior = conversation.turn.result.preview
        if (!partial.count && !partial.overview) return
        if (partial.count === prior?.count && partial.overview === prior.overview && partial.kind === prior.kind) return
        conversation.turn.result.preview = partial
        update()
      } else if (event.type === 'accepted') log('model', '模型已接收请求', '正在结合已提供的信息生成安排')
      else if (event.type === 'searching') log('search', '正在联网搜索')
      else if (event.type === 'searched') log('search', '已完成联网搜索', event.query)
      else if (event.type === 'searchUnavailable') log('search', '联网搜索不可用', '价格和开放信息需要再核实')
      else if (event.type === 'buffered') log('model', '当前模型将一次性返回结果')
      else if (event.type === 'backup') {
        delete conversation.turn.result.preview
        log('model', '已切换到备用模型')
      }
    }
    while (true) {
      try {
        delete conversation.turn.result.preview
        log('model', feedback ? '正在补全步骤与细节' : refreshed ? '正在根据预报调整安排' : '正在梳理需求和时间安排', dateNotes(conversation.messages, conversation.today))
        const response = await complete(config, [
          { role: 'system', content: systemContent(conversation, config.search) },
          ...history,
          ...(feedback ? [{ role: 'user', content: feedback }] : []),
        ], fetchImpl, 240_000, report)
        // 直到给出草稿时才明确出行信息的情况：查到天气后让模型带着天气重新生成一次
        if (!refreshed && (await findWeather(conversation, response, log)) && response.type === 'draft') {
          refreshed = true
          continue
        }
        const result = accept(response)
        if (result.draft && (streamed || pool || result.draft.summary)) checkDetails(result.draft, conversation)
        return result
      } catch (error) {
        if (!(error instanceof OutputError) || ++attempts >= attemptLimit) throw error
        feedback = '你上一次的输出无法使用：' + error.message + '。请按要求重新输出完整的 JSON 对象。'
      }
    }
  }

  async function resolveTurn(conversation, log, update) {
    const { today, messages } = conversation
    // 校验模型的回答；通过后才写入对话记录，重试时失败的输出不会留在对话里
    const accept = (response, source) => {
      if (response?.type === 'form' || response?.type === 'question') {
        if (messages.filter((message) => message.role === 'assistant' && !message.internal).length >= questionLimit)
          throw new OutputError('追问次数已用完，请直接输出 draft')
        const form = readForm(response)
        const signature = form.fields.map((field) => field.label).join('|')
        if (signature === conversation.asked) throw new OutputError('AI 重复了上一个问题，请重试这一步')
        return { status: 'form', form, signature, say: form.title + '：' + signature.replace(/\|/g, '、') }
      }
      if (response?.type !== 'draft') throw new OutputError('AI 返回的对话内容有误，请重试这一步')
      let planDay
      try {
        planDay = date(response.draft?.day)
      } catch (error) {
        if (!(error instanceof Notice)) throw error
        throw new OutputError('AI 返回了无效的计划日期，请重试这一步')
      }
      if (planDay < today) throw new OutputError('AI 返回的计划日期早于今天，请重试这一步')
      const draft = readDraft(response.draft, { today, planDay })
      return {
        status: 'completed',
        draft: { ...draft, source },
        say: '待办整理好了。你可以先检查和编辑，再创建计划。',
      }
    }
    // 表单里已经填了出行信息时先查好天气，模型生成草稿时就能直接使用
    const initial = messages.length === 1 && starter(messages[0].content, today)
    let output
    if (initial && (pool || !config)) {
      Object.assign(conversation.fields, initial.known)
      log('form', '已识别需要补充的信息', initial.fields.map((field) => field.label.replace(/？$/, '')).join(' · '))
      output = accept(initial, 'rules')
    } else if (config) {
      await findWeather(conversation, null, log)
      output = await askModel(conversation, (response) => accept(response, 'model'), log, update)
    } else {
      log('model', '未配置模型，使用本地规则')
      output = accept(ruleResponse(conversation), 'rules')
    }
    const { say, signature, ...result } = output
    if (say) messages.push({ role: 'assistant', content: say })
    if (signature) conversation.asked = signature
    // 保存最新草稿，用户提出修改意见时以它为基础
    if (result.draft) conversation.draft = result.draft
    return result
  }

  async function run(conversation, update = () => {}) {
    const { turn, events } = conversation
    function log(type, title, detail = '') {
      events.push({ type, title, detail, at: Date.now() })
      if (events.length > 60) events.shift()
      update()
    }
    try {
      const result = await resolveTurn(conversation, log, update)
      if (result.draft) log('done', '已按日期整理 ' + result.draft.tasks.length + ' 项待办', result.draft.summary)
      else log('form', result.form.title, '需要补充 ' + result.form.fields.length + ' 项信息')
      turn.result = result
    } catch (error) {
      const known = error instanceof ModelError || error instanceof Notice
      if (!known) console.error('AI conversation turn failed', error.name)
      turn.result = { status: 'failed', message: known ? error.message : 'AI 暂时不可用，请稍后重试' }
      log('error', '这一步未完成', turn.result.message)
    }
  }

  // 先构造可持久化的轮次，提交成功后才运行。相同请求重发时返回已有结果。
  function prepare(previous, input, kind) {
    const id = readId(input.conversationId)
    const from = readId(input.turnId)
    if (kind === 'start') {
      const text = readText(input.text)
      const today = date(input.today)
      if (previous) {
        if (previous.firstTurnId !== from || previous.messages[0].content !== text || previous.today !== today)
          throw new Notice('这条对话已存在，请继续当前对话')
        return previous
      }
      const answers = Array.isArray(input.answers) ? input.answers.slice(-questionLimit).map(readText) : []
      return {
        id, today, firstTurnId: from, messages: [text, ...answers].map((content) => ({ role: 'user', content })),
        fields: {}, events: [], turnIds: [from], turn: { id: from, startedAt: Date.now(), result: { status: 'running' } },
      }
    }
    if (!previous) throw new ModelError('对话已失效，请重新开始', 410)
    const { turn } = previous
    const next = readId(input.nextTurnId)
    const revise = kind === 'revise'
    const answer = kind === 'retry' ? undefined : readText(revise ? input.text : input.answer)
    if (turn.id === next && turn.parentId === from && turn.answer === answer) return previous
    const ready = kind === 'retry' ? 'failed' : revise ? '' : 'form'
    if (turn.id !== from || previous.turnIds.includes(next) || turn.result.status === 'running' ||
        (ready ? turn.result.status !== ready : !previous.draft))
      throw new ModelError('对话已有更新，请重新打开', 409)
    const conversation = structuredClone(previous)
    conversation.turnIds.push(next)
    if (revise) {
      if (input.draft)
        conversation.draft = readDraft(input.draft, { today: conversation.today, planDay: conversation.draft.day })
      // 留下修订边界，避免以前的修改指令被当成表单回答写入计划备注。
      for (const message of conversation.messages) {
        if (message.internal) message.content = ''
      }
      conversation.messages.push(
        { role: 'assistant', content: JSON.stringify({ type: 'draft', draft: conversation.draft }), internal: true },
        { role: 'user', content: answer },
      )
    } else if (kind === 'answer') {
      conversation.messages.push({ role: 'user', content: answer })
      const fields = readFields(input.fields)
      for (const field of turn.result.form.fields) {
        const value = fields[field.key]
        if (!value) continue
        if (field.control === 'date') fields[field.key] = dateMentions(value, conversation.today)[0]?.day || value
        if (field.control === 'duration' && !/^([1-9]|[12]\\d|30)$/.test(value))
          throw new Notice('请选择 1 至 30 天')
      }
      Object.assign(conversation.fields, fields)
    }
    conversation.turn = { id: next, parentId: from, answer, startedAt: Date.now(), result: { status: 'running' } }
    return conversation
  }

  if (pool) return createPersistentConversations(pool, { prepare, run, snapshot, readId })
  function submit(kind) {
    return (userId, input) => {
      const lookup = key(userId, input.conversationId)
      for (const [id, item] of conversations) {
        if (item.expiresAt <= Date.now()) conversations.delete(id)
      }
      const previous = conversations.get(lookup)
      const conversation = prepare(previous, input, kind)
      if (conversation === previous) return snapshot(previous)
      checkIdle(userId)
      if (!previous && conversations.size >= conversationLimit) throw new ModelError('AI 当前较忙，请稍后再试', 429)
      conversations.set(lookup, conversation)
      conversation.expiresAt = Infinity
      runningUsers.add(userId)
      void run(conversation).finally(() => {
        conversation.expiresAt = Date.now() + lifetime
        runningUsers.delete(userId)
      })
      return snapshot(conversation)
    }
  }
  return {
    start: submit('start'), reply: submit('answer'), retry: submit('retry'), revise: submit('revise'),
    get: (userId, input) => snapshot(find(userId, input.conversationId)),
  }
}

module.exports = { createConversationService }
