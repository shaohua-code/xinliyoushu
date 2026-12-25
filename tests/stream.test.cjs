'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { complete, configureModel } = require('../server/ai/model-client')
const { createConversationService } = require('../server/ai/conversation')
const { starter, preview, checkDetails } = require('../server/ai/planning')
const { readDraft } = require('../server/ai/plan-generator')

const today = '2027-01-15'
const env = { AI_BASE_URL: 'https://example.test/v1/responses', AI_MODEL: 'primary' }
const input = { text: '帮忙整理厨房', today, conversationId: 'conversation01', turnId: 'firstturn' }
const event = (value) => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const stream = (body) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
const pause = () => new Promise(setImmediate)

test('短句追问保留已有城市和相对日期，按场景选择字段', () => {
  const trip = starter('我明天要去深圳玩', today)
  assert.deepEqual(trip.known, { destination: '深圳', startDate: '2027-01-16' })
  assert.deepEqual(trip.fields.map((f) => f.key), ['days', 'people', 'budget', 'origin', 'preference'])
  const travel = starter('我想出去玩', today)
  assert.equal(travel.fields.find((f) => f.key === 'days').control, 'duration')
  assert.ok(travel.fields[0].options.includes('湖南衡山'))
  assert.ok(starter('我想吃鸡', today).fields[0].options.includes('黄焖鸡'))
  assert.ok(starter('我要结婚', today).fields.some((f) => f.key === 'guests'))
  assert.equal(starter('我明天去深圳玩两天，直接生成', today), null)
})

test('流式显示公开摘要、工具调用和待办。跨中文字符断包，忽略推理事件', async () => {
  let controller
  const service = createConversationService(env, async (_, options) => {
    const request = JSON.parse(options.body)
    assert.equal(request.stream, true)
    assert.equal(request.tools[0].type, 'web_search')
    return stream(new ReadableStream({ start(c) { controller = c } }))
  })
  service.start('one', input)
  await pause()
  const task = { day: today, time: '', title: '清点调料', steps: ['取出调料', '按用途分类'], note: '常用的放在外侧' }
  const draft = { title: '厨房收纳', summary: '先清点再归位', kind: 'home', day: today,
    tasks: [task, { ...task, title: '清洁台面', assignee: '小明' }] }
  const answer = JSON.stringify({ type: 'draft', draft })
  const split = answer.indexOf('清洁台面')
  const first = Buffer.from(event({ type: 'response.reasoning_text.delta', delta: '内部字段' }) +
    event({ type: 'response.web_search_call.in_progress' }) +
    event({ type: 'response.output_item.done', item: { id: 'search', type: 'web_search_call', status: 'completed', action: { query: '厨房收纳' } } }) +
    event({ type: 'response.output_text.delta', delta: answer.slice(0, split) }))
  for (let i = 0; i < first.length; i += 5) controller.enqueue(first.subarray(i, i + 5))
  await pause()
  const partial = service.get('one', input)
  assert.equal(partial.status, 'running')
  assert.deepEqual(partial.preview.items, ['清点调料'])
  assert.equal(partial.preview.overview, draft.summary)
  assert.ok(partial.events.some((e) => e.detail === '厨房收纳'))
  assert.doesNotMatch(JSON.stringify(partial), /内部字段/)
  controller.enqueue(Buffer.from(event({ type: 'response.output_text.delta', delta: answer.slice(split) }) +
    event({ type: 'response.completed', response: { status: 'completed' } })))
  controller.close()
  await pause()
  const result = service.get('one', input)
  assert.equal(result.status, 'completed')
  assert.equal(result.draft.tasks[1].title, '小明：清洁台面')
  assert.deepEqual(preview('{"summary":"计划中').overview, '计划中')
})

test('Chat Completions 流只接受完整结果，拒绝断流', async () => {
  const config = configureModel({ ...env, AI_BASE_URL: 'http://127.0.0.1:1000/v1' })
  const chunk = event({ choices: [{ delta: { content: '{"type":"form"}' } }] })
  const send = (end) => complete(config, [], async () => stream(chunk + end), 5000, () => {})
  await assert.rejects(send(''), /中断/)
  assert.equal((await send('data: [DONE]\n\n')).type, 'form')
})

test('原网关的主备模型失败后，用独立的 DeepSeek 接口和密钥流式生成', async () => {
  const config = configureModel({ ...env, AI_API_KEY: 'gateway-key',
    AI_FALLBACK_MODEL: 'same-gateway', AI_DEEPSEEK_API_KEY: 'deepseek-key' })
  const messages = [{ role: 'system', content: '输出 JSON' }, { role: 'user', content: '整理厨房' }]
  const attempted = []
  const events = []
  const result = await complete(config, messages, async (url, options) => {
    const body = JSON.parse(options.body)
    attempted.push(body.model)
    if (url.host === 'example.test') {
      assert.equal(url.pathname, '/v1/responses')
      assert.equal(options.headers.Authorization, 'Bearer gateway-key')
      return new Response(null, { status: body.model === 'primary' ? 503 : 429 })
    }
    assert.equal(url.href, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer deepseek-key')
    assert.equal(body.stream, true)
    assert.deepEqual(body.response_format, { type: 'json_object' })
    assert.equal(body.reasoning_effort, 'none')
    assert.equal(body.tools, undefined)
    assert.match(body.messages[0].content, /无法联网搜索/)
    assert.deepEqual(body.messages[1], messages[1])
    return stream(event({ choices: [{ delta: { content: '{"type":"draft"}' }, finish_reason: 'stop' }] }))
  }, 5000, (entry) => events.push(entry.type))
  assert.deepEqual(attempted, ['primary', 'same-gateway', 'deepseek-flash'])
  assert.deepEqual(events, ['backup', 'backup', 'searchUnavailable', 'text'])
  assert.deepEqual(result, { type: 'draft' })
})

test('原网关超时后，DeepSeek 仍有独立的可用时间', async () => {
  const config = configureModel({ ...env, AI_DEEPSEEK_API_KEY: 'deepseek-key' })
  const result = await complete(config, [], async (url, { signal }) => {
    if (url.host === 'example.test') await delay(1000, null, { signal })
    assert.equal(url.host, 'api.deepseek.com')
    assert.equal(signal.aborted, false)
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
  }, 300)
  assert.deepEqual(result, { ok: true })
})

test('检查每日覆盖和执行细节，缺少备注、步骤或某天行程时要求补齐', () => {
  const trip = { fields: { startDate: today, days: '2' }, messages: [{ content: '去旅行' }] }
  const draft = readDraft({ title: '旅行', kind: 'trip', day: today,
    tasks: Array.from({ length: 5 }, (_, i) => ({ title: '地点' + i, day: today, time: '', steps: ['预约', '入场'], note: '提前到' })),
  }, { today, planDay: today })
  assert.throws(() => checkDetails(draft, trip), /2027-01-16/)
  draft.tasks[4].day = '2027-01-16'
  checkDetails(draft, trip)
  draft.tasks[2].note = ''
  assert.throws(() => checkDetails(draft, trip), /具体备注/)
})
