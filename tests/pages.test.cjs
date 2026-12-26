'use strict'
// Exercise the actual mini-program pages, data layer, backend entry and permission code.
// Only the WeChat host, backend transport and timers are replaced.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm')
const root = path.join(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)))
const touch = (dataset = {}, detail = {}) => ({ currentTarget: { dataset }, detail })
const app = 'wx0000000000000000'
const { createConversationService } = require('../server/ai/conversation')
function service(conversation = createConversationService({})) {
  const people = new Map(),
    plans = new Map(),
    { execute, digest } = require('../server/services/plan-service'),
    generatePlan = require('../server/ai/plan-generator').createPlanGenerator({})
  const store = {
    user: async (uid) => clone(people.get(uid)),
    users: async (ids) => clone(ids.map((id) => people.get(id)).filter(Boolean)),
    setUser: async (_id, data) => people.set(_id, clone({ _id, ...data })),
    plan: async (id) => clone(plans.get(id)),
    list: async (uid) => clone([...plans.values()].filter((p) => p.members.includes(uid))),
    add: async (_id, data) => {
      assert(!plans.has(_id))
      plans.set(_id, clone({ _id, ...data }))
    },
    replace: async (p, rev) => {
      if (plans.get(p._id)?.rev !== rev) return false
      plans.set(p._id, clone(p))
      return true
    },
  }
  return (OPENID, APPID = app) => {
    if (!OPENID || APPID !== app) return async () => ({ ok: false, message: '请从微信内打开' })
    const uid = digest(APPID + ':' + OPENID).slice(0, 32)
    return async (request) => {
      try {
        const actions = { aiStart: conversation.start, aiReply: conversation.reply, aiStatus: conversation.get, aiRetry: conversation.retry, aiRevise: conversation.revise }
        const ai = actions[request.action]
        if (ai) return { ok: true, data: ai(uid, request) }
        if (request.action === 'generatePlan') return { ok: true, data: { status: 'completed', draft: await generatePlan(uid, request) } }
        return { ok: true, data: await execute(store, uid, request) }
      } catch (error) {
        return { ok: false, message: error.message, status: error.status }
      }
    }
  }
}
function device(main, cache = new Map(), { platform = 'ios', local = false, cloud = false, voiceApis } = {}) {
  const calls = [],
    toasts = [],
    nav = [],
    sizes = [],
    modals = []
  const wx = {
    getDeviceInfo: () => ({ platform }),
    getImageInfo: ({ src, success }) => success({ path: src }),
    showModal: (dialog) => modals.push(dialog),
    login: async ({ success }) => success({ code: 'test-code' }),
    request: async ({ url, data, success, fail }) => {
      if (url.endsWith('/api/auth/' + (local ? 'local' : 'login')))
        return success({ statusCode: 200, data: { ok: true, token: 'test-token' } })
      calls.push(clone(data))
      try {
        const result = await main(clone(data))
        success({ statusCode: result.ok ? 200 : result.status || 400, data: clone(result) })
      } catch (error) {
        fail(error)
      }
    },
    hideShareMenu() {},
    stopPullDownRefresh() {},
    setNavigationBarTitle() {},
    pageScrollTo() {},
    navigateBack() {
      nav.push('back')
    },
    redirectTo({ url }) {
      nav.push(url)
    },
    navigateTo({ url }) {
      nav.push(url)
    },
    showToast({ title }) {
      toasts.push(title)
    },
    getStorageSync: (key) => cache.get(key),
    setStorageSync(key, value) {
      cache.set(key, clone(value))
    },
  }
  const modules = { '../api-config': { baseUrl: 'https://api.test', local }, './planner': require('../miniprogram/lib/planner') }
  if (cloud) {
    modules['../api-config'] = { transport: 'anyservice', env: 'test-env', service: 'xinliprod', local: false }
    wx.canIUse = () => true
    wx.cloud = {
      init() {},
      callContainer: ({ path, data, header }) => {
        assert.equal(header['X-AnyService-Name'], 'xinliprod')
        assert.equal(header['X-WX-SERVICE'], 'tcbanyservice')
        assert(!header['X-AnyService-Authorization'])
        if (path === '/api/auth/login') return Promise.resolve({ statusCode: 200, data: { ok: true, token: 'test-token' } })
        assert.equal(path, '/api/data')
        assert.equal(header.Authorization, 'Bearer test-token')
        calls.push(clone(data))
        return main(clone(data)).then(result => ({ statusCode: result.ok ? 200 : result.status || 400, data: clone(result) }))
      },
    }
    wx.request = () => { throw Error('Cloud requests must not use HTTP transport') }
  }
  modules['../../lib/planner'] = modules['./planner']
  wx.requirePrivacyAuthorize = () => nav.push('privacy prompt')
  Object.assign(wx, voiceApis)
  const common = { wx, require: (name) => modules[name], setInterval: () => 1, clearInterval() {}, setTimeout: setImmediate }
  const backend = {}
  vm.runInNewContext(read('miniprogram/lib/backend.js'), { ...common, module: backend })
  modules['./backend'] = backend.exports
  // 到期提醒订阅封装同样通过沙箱 require 加载，需在 data.js 之前注册进模块表
  const notifyModule = {}
  vm.runInNewContext(read('miniprogram/lib/notify.js'), { ...common, module: notifyModule })
  modules['./notify'] = modules['../../lib/notify'] = notifyModule.exports
  const exports = {}
  vm.runInNewContext(read('miniprogram/lib/data.js'), { ...common, module: exports })
  const d = (modules['../../lib/data'] = exports.exports)
  const quick = {}
  vm.runInNewContext(read('miniprogram/lib/quick.js'), { ...common, module: quick, require: (name) => name === './notify' ? modules['./notify'] : d })
  modules['../../lib/quick'] = quick.exports
  // 左滑手势 mixin 与页面同样通过沙箱 require 加载，需注册进模块表
  const rowSwipe = {}
  vm.runInNewContext(read('miniprogram/lib/rowswipe.js'), { ...common, module: rowSwipe, require: () => d })
  modules['../../lib/rowswipe'] = rowSwipe.exports
  // 步骤查看/待认领弹层 mixin 同样通过沙箱 require 加载
  const taskSheet = {}
  vm.runInNewContext(read('miniprogram/lib/task-sheet.js'), { ...common, module: taskSheet, require: () => d })
  modules['../../lib/task-sheet'] = taskSheet.exports
  const voice = {}
  vm.runInNewContext(read('miniprogram/lib/voice.js'), { wx, module: voice })
  modules['../../lib/voice'] = voice.exports
  function page(name) {
    let p
    const base = 'miniprogram/pages/' + name + '/index'
    vm.runInNewContext(read(base + '.js'), {
      ...common,
      setTimeout: () => 1,
      clearTimeout() {},
      Page: (definition) => {
        p = definition
      },
    })
    const wxml = read(base + '.wxml')
    for (const [, fn] of wxml.matchAll(/(?:bind|catch):?[\w-]+="(\w+)"/g))
      assert.equal(typeof p[fn], 'function', base + ' ' + fn)
    p.setData = (patch) => {
      sizes.push(Buffer.byteLength(JSON.stringify(patch)))
      for (const [key, value] of Object.entries(patch)) {
        const keys = key.split('.'),
          last = keys.pop()
        const target = keys.reduce((obj, k) => (obj[k] ||= {}), p.data)
        target[last] = clone(value)
      }
    }
    return p
  }
  return { d, page, nav, toasts, calls, sizes, modals }
}
test('后端只认登录生成的服务身份，拒绝无身份、错 AppID 和传参冒用身份', async () => {
  const connect = service(),
    request = { action: 'snapshot', APPID: app, OPENID: 'forged', uid: 'forged' }
  assert.equal((await connect('')(request)).ok, false)
  assert.equal((await connect('abc', 'other')(request)).ok, false)
  const reply = await connect('one')(request)
  assert.equal(reply.ok, true)
  assert.equal(
    reply.data.me,
    require('../server/services/plan-service')
      .digest(app + ':one')
      .slice(0, 32),
  )
  assert(!JSON.stringify(reply).includes('forged'))
})
test('双设备模拟，TDesign 分享卡 → 好友补资料 → 申请 → 消息页审批 → 认领 → 转办确认', async () => {
  const connect = service(),
    a = device(connect('first')),
    b = device(connect('second'))
  const day = a.d.day()
  const { planId } = await a.d.mutate('create', {
    plan: {
      title: '周六去露营',
      kind: 'camp',
      day,
      tasks: [{ title: '搭帐篷', steps: ['清点地钉', '选好位置'], day, time: '14:30', open: true }],
    },
  })
  const plan = a.page('plan')
  plan.onLoad({ id: planId })
  await plan.onShow()
  await plan.show()
  assert.match(plan.data.question.title, /朋友认出你/)
  await plan.acceptQuestion()
  assert.equal(a.nav.at(-1), '/pages/profile/index?id=')
  const profile = a.page('profile')
  await profile.onLoad()
  assert.equal(profile.data.nickname, '')
  profile.input({ detail: { value: '小圆' } })
  await profile.save({ detail: { value: {} } })
  assert.equal(a.nav.at(-1), 'back')
  await plan.onShow()
  assert.equal(plan.data.popup, true)
  assert.equal(plan.onShareAppMessage({ from: 'menu' }).path, '/pages/home/index')
  const card = plan.onShareAppMessage({ from: 'button', target: { dataset: {} } })
  assert.match(card.path, /^\/pages\/join\/index\?planId=[\da-f]{28}&code=[\da-f]{48}$/)
  assert.equal(card.imageUrl, '/assets/camp.png')
  assert.equal(plan.data.popup, true)
  assert.equal(plan.onShareAppMessage({ from: 'button' }).path, card.path)
  plan.hide()
  assert.equal(plan.ticket, null)
  assert.equal(plan.data.popup, false)
  assert(!card.title.includes('搭帐篷'))
  const join = b.page('join')
  join.onLoad(Object.fromEntries(new URLSearchParams(card.path.split('?')[1])))
  await join.onShow()
  assert.equal(join.data.preview.title, '周六去露营')
  assert.equal(join.data.self.hasProfile, false)
  assert.equal(b.d.plans().length, 0)
  const guest = b.page('profile')
  await guest.onLoad()
  await guest.save({ detail: { value: { nickname: '阿明' } } })
  await join.onShow()
  await join.apply()
  assert.equal(join.data.preview.waiting, true)
  assert.equal(b.d.plans().length, 0)
  const inbox = a.page('community')
  inbox.onLoad({ type: 'messages' })
  await inbox.onShow()
  const home = a.page('home')
  home.onLoad({})
  const respond = async (kind) => {
    await home.refresh()
    assert.equal(home.data.pendingCount, 1)
    await inbox.refresh()
    const n = inbox.data.notes[0]
    assert.equal(n.kind, kind)
    assert.equal(n.from.name, '阿明')
    await inbox.reply(touch({ id: n.id, kind: n.kind, pid: n.planId, ok: 'yes' }))
    assert.equal(inbox.data.notes.length, 0)
    await home.refresh()
    assert.equal(home.data.pendingCount, 0)
  }
  await respond('review')
  await join.reload()
  assert.equal(b.nav.at(-1), '/pages/plan/index?id=' + planId)
  const task = b.page('task')
  task.onLoad({ id: b.d.plans()[0].tasks[0].id })
  await task.onShow()
  await task.claim()
  assert.equal(task.data.row.who, '阿明')
  await task.step(touch({ i: 0 }, { checked: true }))
  task.show()
  await task.transfer(touch({ id: a.d.me() }))
  assert(task.data.row.waiting)
  await home.refresh()
  home.check(touch({ id: task.data.row.id }))
  assert.match(home.data.question.content, /取消.*转办/)
  home.dismissQuestion()
  await respond('transfer')
  await task.onShow()
  assert.equal(task.data.row.who, '小圆')
  assert.equal(task.data.row.checked, 1)
  assert.equal(task.data.row.can, false)
  assert.equal(task.data.row.waiting, false)
  assert.equal(a.d.plans()[0].tasks[0].time, '14:30')
  const hostTask = a.page('task')
  hostTask.onLoad({ id: task.data.row.id })
  await hostTask.onShow()
  // 详情页直接打开责任分配弹层，选择成员即保存
  hostTask.openAssign()
  assert.equal(hostTask.data.pickingOwner, true)
  await hostTask.chooseAssign(touch({ id: b.d.me() }))
  assert.equal(hostTask.data.pickingOwner, false)
  await task.onShow()
  assert.equal(task.data.row.who, '阿明')
  hostTask.edit()
  hostTask.input(touch({ key: 'time' }, { value: '16:47' }))
  await hostTask.save()
  await task.onShow()
  assert.equal(task.data.row.who, '阿明')
  assert.equal(task.data.row.time, '16:47')
  assert.equal(task.data.row.checked, 1)
})
test('首页点负责人换人走 editTask：steps 传字符串数组，完成状态保留不报输入错误', async () => {
  const connect = service(),
    a = device(connect('first')),
    b = device(connect('second'))
  await a.d.mutate('profile', { name: '小圆' })
  await b.d.mutate('profile', { name: '阿明' })
  const day = a.d.day()
  const { planId } = await a.d.mutate('create', {
    plan: {
      title: '周六去露营',
      kind: 'camp',
      day,
      tasks: [{ title: '搭帐篷', steps: ['清点地钉', '选好位置'], day, time: '14:30' }],
    },
  })
  const { code, inviteId } = await a.d.mutate('invite', { planId })
  await b.d.call('apply', { planId, code })
  await a.d.sync()
  await a.d.mutate('review', { planId, inviteId, ok: true })
  const taskId = a.d.plans()[0].tasks[0].id
  // 先勾掉一个步骤，换负责人后完成状态应原样保留
  await a.d.mutate('step', { planId, taskId, index: 0, checked: true })
  const home = a.page('home')
  home.onLoad({})
  home.ownerTap(touch({ id: taskId }))
  assert.equal(home.data.sheet.type, 'owner')
  await home.claimSheet(touch({ id: b.d.me() }))
  assert.deepEqual(home.data.sheet, null)
  assert.deepEqual(a.toasts, ['已分配给 阿明'])
  const updated = a.d.plans()[0].tasks[0]
  assert.equal(updated.owner, b.d.me())
  assert.deepEqual(
    updated.steps.map((s) => ({ text: s.text, done: s.done })),
    [
      { text: '清点地钉', done: true },
      { text: '选好位置', done: false },
    ],
  )
})
test('语音填入已有文字后面，取消和离开页面都不会提交录音或生成计划', async () => {
  const account = service()('voice-input')
  const handlers = {}
  const removed = []
  let resolveTranscript
  const a = device(input => {
    if (input.action === 'voiceStatus') return { ok: true, data: { available: true } }
    if (input.action === 'transcribeSpeech')
      return new Promise(resolve => { resolveTranscript = resolve })
    return account(input)
  }, new Map(), {
    voiceApis: {
      requirePrivacyAuthorize: ({ success }) => success(),
      authorize: ({ scope, success }) => { assert.equal(scope, 'scope.record'); success() },
      getRecorderManager: () => ({
        onStart: callback => { handlers.start = callback },
        onStop: callback => { handlers.stop = callback },
        onError() {},
        start: () => handlers.start(),
        stop: () => handlers.stop({ duration: 1000, tempFilePath: 'wxfile://voice.mp3' }),
      }),
      getFileSystemManager: () => ({
        readFile: ({ encoding, success }) => { assert.equal(encoding, 'base64'); success({ data: 'YQ==' }) },
        unlink: ({ filePath }) => removed.push(filePath),
      }),
    },
  })
  const page = a.page('ai')
  const settle = () => new Promise(resolve => setImmediate(resolve))
  page.onLoad({})
  await page.onShow()
  await settle()
  assert.equal(page.data.voiceAvailable, true)
  page.input(touch({ key: 'text' }, { value: '周六出游' }))

  const cancelled = page.toggleVoice()
  await settle()
  assert.equal(page.data.voiceState, 'recording')
  page.cancelVoice()
  await cancelled
  assert.equal(a.calls.filter(call => call.action === 'transcribeSpeech').length, 0)
  assert.equal(removed.length, 1)

  async function submitRecording() {
    const recording = page.toggleVoice()
    await settle()
    await page.toggleVoice()
    await settle()
    assert.equal(page.data.voiceState, 'transcribing')
    return { recording }
  }
  const saved = await submitRecording()
  resolveTranscript({ ok: true, data: { text: '预算1000元。' } })
  await saved.recording
  assert.equal(page.data.text, '周六出游\n预算1000元。')
  assert.equal(page.data.voiceState, '')
  assert.match(a.d.db.inputs[a.d.me()], /预算1000元/)

  const hidden = await submitRecording()
  page.onHide()
  resolveTranscript({ ok: true, data: { text: '页面已离开' } })
  await hidden.recording
  assert.equal(page.data.text, '周六出游\n预算1000元。')
  assert.equal(removed.length, 3)
  assert.equal(a.calls.filter(call => call.action === 'aiStart').length, 0)
})

test('AI 页面冷启动只恢复当前账号草稿，确认后创建计划', async () => {
  const connect = service(),
    cache = new Map(),
    one = device(connect('one'), cache)
  const editor = one.page('ai')
  editor.onLoad({})
  await editor.onShow()
  editor.example(touch({ i: 0 }))
  const two = device(connect('two'), cache),
    other = two.page('ai')
  other.onLoad({})
  await other.onShow()
  assert.equal(other.data.text, '')
  const again = device(connect('one'), cache),
    resume = again.page('ai')
  resume.onLoad({})
  await resume.onShow()
  assert.equal(resume.data.text, editor.data.text)
  await resume.start()
  assert.equal(resume.data.job.status, '等你回答')
  assert.match(resume.data.job.messages[1].content, /哪天/)
  resume.input(touch({ key: 'values.answer' }, { value: '明天，过夜露营' }))
  const reopened = device(connect('one'), cache)
  const resumedChat = reopened.page('ai')
  resumedChat.onLoad({ id: resume.data.job.id })
  await resumedChat.onShow()
  assert.equal(resumedChat.data.values.answer, '明天，过夜露营')
  await resumedChat.reply()
  assert.equal(resumedChat.data.job.status, '确认草稿')
  assert.equal(resumedChat.data.job.source, 'rules')
  assert.equal(resumedChat.data.job.date, reopened.d.day(1))
  // 回答连同字段名称一起发给 AI
  assert.equal(resumedChat.data.job.messages[2].content, '预计哪天做这件事：明天，过夜露营')
  resumedChat.edit(touch({ i: 0 }))
  resumedChat.input(touch({ key: 'draft.note' }, { value: '先确认营地可过夜' }))
  resumedChat.input(touch({ key: 'draft.time' }, { value: '07:41' }))
  resumedChat.chooseDraftOwner(touch({ mine: 'yes' }))
  resumedChat.save()
  assert.equal(reopened.d.plans().length, 0)
  await resumedChat.publish()
  assert.equal(reopened.d.plans().length, 1)
  assert.equal(reopened.d.jobs().length, 0)
  assert(reopened.d.plans()[0].tasks.some((task) => task.note === '先确认营地可过夜'))
  const edited = reopened.d.plans()[0].tasks.find((task) => task.note === '先确认营地可过夜')
  assert.equal(edited.time, '07:41')
  assert.equal(edited.owner, reopened.d.me())
})
test('AI 追问支持点选回答并显示分阶段进度', async () => {
  let calls = 0
  const conversation = createConversationService({
    AI_BASE_URL: 'http://127.0.0.1:11434/v1',
    AI_MODEL: 'test',
  }, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    const today = messages[0].content.match(/today=(\d{4}-\d\d-\d\d)/)[1]
    const response = calls++ === 0
      ? { type: 'question', question: '你打算什么时候去？', options: ['明天', '周六'] }
      : {
        type: 'draft',
        draft: {
          title: '公园散步',
          kind: 'other',
          day: today,
          tasks: [{ title: '准备水和外套', day: today, time: '', steps: [], note: '' }],
        },
      }
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] })
  })
  const client = device(service(conversation)('interactive'))
  const page = client.page('ai')
  page.onLoad({})
  await page.onShow()
  page.input(touch({ key: 'text' }, { value: '想带朋友去公园走走' }))
  await page.start()
  assert.equal(page.data.job.status, '等你回答')
  // 模型按单个问题输出时，页面同样把它渲染成只有一个字段的表单
  assert.deepEqual(page.data.formFields.map(({ label, control }) => [label, control]), [['你打算什么时候去？', 'date']])
  assert.deepEqual(page.data.formFields[0].options.map(({ value }) => value), ['明天', '周六'])
  assert.equal(page.data.questionNumber, 1)
  assert.equal(page.data.conversationStage, 1)
  await page.chooseField(touch({ key: 'answer', value: '明天' }))
  await page.reply()
  assert.equal(page.data.job.status, '确认草稿')
  assert.equal(page.data.formFields.length, 0)
  assert.equal(page.data.conversationStage, 2)
  assert.equal(page.data.job.messages[2].content, '你打算什么时候去：明天')
})
test('AI 按需要补充的信息动态生成表单，页面渲染点选、日期、时间、数字和文本控件并一次提交', async () => {
  const seen = []
  const conversation = createConversationService({
    AI_BASE_URL: 'http://127.0.0.1:11434/v1',
    AI_MODEL: 'test',
  }, async (_, options) => {
    // 表单里填了目的地和日期后服务端会查询天气，这里不模拟天气接口
    if (!options?.body) return Response.json({})
    const messages = JSON.parse(options.body).messages
    const users = messages.filter((message) => message.role === 'user')
    if (users.length > 1) seen.push(users.at(-1).content)
    const today = messages[0].content.match(/today=(\d{4}-\d\d-\d\d)/)[1]
    // 用户只说了「我想出去玩」，模型据此列出需要补充的字段
    const response = users.length === 1
      ? {
        type: 'form',
        title: '补充出行信息',
        fields: [
          { key: 'destination', label: '想去哪里玩？', control: 'select', options: ['湖南衡山', '深圳', '杭州西湖'], placeholder: '也可以自己输入' },
          { key: 'startDate', label: '出发日期', control: 'date', options: ['明天', '周六'] },
          { key: 'endDate', label: '返回日期', control: 'date' },
          { key: 'meetTime', label: '几点集合？', control: 'time' },
          { key: 'people', label: '几个人参加？', control: 'number', placeholder: '填写人数' },
          { key: 'wish', label: '还有什么特别要求？', control: 'input', placeholder: '补充要求', optional: true },
        ],
      }
      : {
        type: 'draft',
        draft: { title: '湖边聚会', kind: 'trip', day: today, tasks: [
          { title: '准备出行物品', day: today, time: '', steps: [], note: '' },
        ] },
      }
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] })
  })
  const client = device(service(conversation)('controls'))
  const page = client.page('ai')
  page.onLoad({})
  await page.onShow()
  page.input(touch({ key: 'text' }, { value: '我想出去玩' }))

  await page.start()
  assert.equal(page.data.job.status, '等你回答')
  assert.equal(page.data.formTitle, '补充出行信息')
  // 每个字段按内容使用不同的控件
  assert.deepEqual(page.data.formFields.map(({ key, control }) => [key, control]), [
    ['destination', 'select'], ['startDate', 'date'], ['endDate', 'date'], ['meetTime', 'time'], ['people', 'number'], ['wish', 'input'],
  ])
  assert.deepEqual(page.data.formFields[0].options.map(({ label }) => label), ['湖南衡山', '深圳', '杭州西湖'])
  // 必填字段没填完时不能提交
  await page.reply()
  assert.match(client.toasts.at(-1), /请填写「想去哪里玩」/)
  assert.equal(client.calls.filter(({ action }) => action === 'aiReply').length, 0)
  // 目的地可以点选推荐地点，也可以自己输入
  await page.chooseField(touch({ key: 'destination', value: '湖南衡山' }))
  assert.equal(page.data.values.destination, '湖南衡山')
  page.input(touch({ key: 'values.destination' }, { value: '张家界' }))
  assert.equal(page.data.values.destination, '张家界')
  // 日期用日历选择，不能选今天之前的日期
  page.openCalendar(touch({ key: 'startDate' }))
  assert.equal(page.data.calendarField, 'startDate')
  assert.equal(page.data.calendarFloor, page.data.calendarMin)
  const dayAfter = (offset) => {
    const picked = new Date(page.data.calendarMin + offset * 86400000)
    return [picked.getFullYear(), String(picked.getMonth() + 1).padStart(2, '0'), String(picked.getDate()).padStart(2, '0')].join('-')
  }
  await page.calendarAnswer({ detail: { value: page.data.calendarMin + 86400000 } })
  assert.equal(page.data.calendarField, null)
  assert.equal(page.data.values.startDate, dayAfter(1))
  page.openCalendar(touch({ key: 'startDate' }))
  assert.equal(page.data.calendarValue, new Date(dayAfter(1) + 'T00:00:00').getTime())
  page.closeCalendar()
  assert.equal(page.data.values.startDate, dayAfter(1))
  // 返回日期的日历从已选的出发日期开始
  page.openCalendar(touch({ key: 'endDate' }))
  assert.equal(page.data.calendarFloor, new Date(dayAfter(1) + 'T00:00:00').getTime())
  page.calendarAnswer({ detail: { value: page.data.calendarMin } })
  assert.equal(page.data.calendarField, 'endDate')
  await page.calendarAnswer({ detail: { value: page.data.calendarMin + 2 * 86400000 } })
  assert.equal(page.data.values.endDate, dayAfter(2))
  page.answerPicker(touch({ key: 'meetTime' }, { value: '18:30' }))
  page.input(touch({ key: 'values.people' }, { value: '4' }))
  page.input(touch({ key: 'values.wish' }, { value: '带上水壶' }))
  page.input(touch({ key: 'note' }, { value: '早点出发' }))
  await page.reply()
  assert.equal(page.data.job.status, '确认草稿')
  // 一次提交全部回答：拼成带字段名称的一句话，并按字段名附上结构化内容
  const request = client.calls.find(({ action }) => action === 'aiReply')
  assert.equal(request.answer, '想去哪里玩：张家界；出发日期：' + dayAfter(1) + '；返回日期：' + dayAfter(2) +
    '；几点集合：18:30；几个人参加：4；还有什么特别要求：带上水壶；补充说明：早点出发')
  assert.deepEqual(request.fields, {
    destination: '张家界', startDate: dayAfter(1), endDate: dayAfter(2), meetTime: '18:30', people: '4', wish: '带上水壶',
  })
  assert.deepEqual(seen, [request.answer])
  assert.equal(client.d.plans().length, 0)
})
test('AI 回答失败后重试同一轮，保留对话且等待确认创建', async () => {
  let attempts = 0
  const conversation = createConversationService({ AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'test' }, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    const today = messages[0].content.match(/today=(\d{4}-\d\d-\d\d)/)[1]
    const question = { type: 'question', question: '准备整理哪个房间？' }
    const draft = { title: '整理卧室', kind: 'home', day: today, tasks: [
      { title: '整理衣柜', day: today, time: '', steps: ['取出换季衣物'], note: '' },
    ] }
    attempts++
    // 第二、三次都返回无法解析的内容，自动重试用完后才提示用户
    const content = attempts === 1 ? JSON.stringify(question) : attempts >= 4 ? JSON.stringify({ type: 'draft', draft }) : '{'
    return Response.json({ choices: [{ message: { content } }] })
  })
  const client = device(service(conversation)('retry'))
  const page = client.page('ai')
  page.onLoad({})
  await page.onShow()
  const prompt = '明天整理房间'
  page.input(touch({ key: 'text' }, { value: prompt }))
  await page.start()
  page.input(touch({ key: 'values.answer' }, { value: '卧室' }))
  await page.reply()
  assert.equal(page.data.job.status, '生成失败')
  assert.equal(page.data.job.text, prompt)
  assert.match(page.data.job.error, /格式有误/)
  assert.equal(attempts, 3)
  await page.confirm()
  assert.equal(page.data.job.status, '确认草稿')
  assert.equal(attempts, 4)
  assert.equal(page.data.job.messages.filter(({ content }) => content === '准备整理哪个房间：卧室').length, 1)
  assert.equal(client.calls.filter(({ action }) => action === 'aiRetry').length, 1)
  assert.equal(client.d.plans().length, 0)
})

test('AI 草稿可展开查看步骤，可按修改意见调整，调整失败回到原草稿，补充的回答写进计划备注', async () => {
  let broken = false
  const conversation = createConversationService({ AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'test' }, async (_, options) => {
    const messages = JSON.parse(options.body).messages
    const today = messages[0].content.match(/today=(\d{4}-\d\d-\d\d)/)[1]
    const users = messages.filter(({ role }) => role === 'user')
    if (broken) return Response.json({ choices: [{ message: { content: '{' } }] })
    // 调整时沿用页面传来的计划名，模拟模型在用户改过的草稿上修改
    const edited = users.length > 2 ? JSON.parse(messages.at(-2).content).draft.title : ''
    const response = users.length === 1
      ? { type: 'question', question: '先整理哪个房间？' }
      : {
        type: 'draft',
        draft: {
          title: edited || '整理卧室',
          kind: 'home',
          day: today,
          tasks: [
            { title: '整理衣柜', day: today, time: '', steps: ['取出换季衣物', '按季节挂好'], note: '先清空再分类' },
            { title: '擦地板', day: today, time: '', steps: [], note: '' },
          ],
        },
      }
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] })
  })
  const client = device(service(conversation)('revise'))
  const page = client.page('ai')
  page.onLoad({})
  await page.onShow()
  page.input(touch({ key: 'text' }, { value: '周六整理卧室' }))
  await page.start()
  page.input(touch({ key: 'values.answer' }, { value: '卧室' }))
  await page.reply()
  assert.equal(page.data.job.status, '确认草稿')
  page.toggleRow(touch({ i: 0 }))
  assert.equal(page.data.expanded[0], true)
  // 改计划名和一条待办名，再取消勾选另一条待办
  page.input(touch({ key: 'title' }, { value: '周末整理计划' }))
  page.edit(touch({ i: 0 }))
  page.input(touch({ key: 'draft.title' }, { value: '整理主卧衣柜' }))
  page.save()
  page.pick(touch({ i: 1 }, { checked: false }))
  page.input(touch({ key: 'revision' }, { value: '步骤少一点' }))
  await page.requestRevision()
  assert.equal(page.data.job.status, '确认草稿')
  assert.equal(page.data.job.title, '周末整理计划')
  // 取消勾选的待办不再交给 AI；修改意见显示在对话记录里，发给 AI 的草稿原文不显示
  const request = client.calls.find(({ action }) => action === 'aiRevise')
  assert.equal(request.text, '步骤少一点')
  assert.equal(request.draft.title, '周末整理计划')
  assert.deepEqual(request.draft.tasks.map(({ title }) => title), ['整理主卧衣柜'])
  assert(page.data.conversationMessages.some(({ content }) => content === '步骤少一点'))
  assert(!page.data.conversationMessages.some(({ internal }) => internal))
  assert.deepEqual(page.data.expanded, {})
  // 调整失败时可以回到调整前的草稿
  broken = true
  page.input(touch({ key: 'revision' }, { value: '改到周日' }))
  await page.requestRevision()
  assert.equal(page.data.job.status, '生成失败')
  page.backToDraft()
  assert.equal(page.data.job.status, '确认草稿')
  assert.equal(page.data.job.rows[0].title, '整理衣柜')
  await page.publish()
  // 计划备注保留对话里补充的回答，不记录调整草稿的意见
  assert.equal(client.d.plans()[0].note, '周六整理卧室 · 先整理哪个房间：卧室')
})

test('退出表单后恢复自填地点、天数和补充说明，设备无缓存时也能找到服务器上的对话', async () => {
  const cache = new Map()
  const main = service()('continue')
  const first = device(main, cache)
  const ai = first.page('ai')
  ai.onLoad({})
  await ai.onShow()
  ai.input(touch({ key: 'text' }, { value: '我想出去玩' }))
  await ai.start()
  const id = ai.data.job.id
  ai.toggleSelect(touch({ key: 'destination' }))
  assert.equal(ai.data.openSelect, 'destination')
  ai.customField(touch({ key: 'destination' }))
  ai.fieldInput(touch({ key: 'destination' }, { value: '青岛' }))
  ai.openDuration(touch({ key: 'days' }))
  assert.equal(ai.data.durationField, 'days')
  ai.setDuration({ detail: { value: ['3'] } })
  assert.equal(ai.data.durationField, null)
  ai.input(touch({ key: 'note' }, { value: '每天留两小时午休' }))
  ai.onUnload()
  const again = device(main, cache).page('ai')
  again.onLoad({ id })
  await again.onShow()
  assert.equal(again.data.values.days, '3')
  assert.equal(again.data.values.destination, '青岛')
  assert.equal(again.data.customFields.destination, true)
  assert.equal(again.data.note, '每天留两小时午休')
  const clean = device(async (request) => {
    const result = await main(request)
    if (request.action === 'snapshot') result.data.conversations = [{ id, turnId: ai.data.job.turnId, text: '我想出去玩' }]
    return result
  })
  const restored = clean.page('ai')
  restored.onLoad({ id })
  await restored.onShow()
  await new Promise(setImmediate)
  assert.equal(restored.data.job.status, '等你回答')
  assert.equal(restored.data.formFields[0].key, 'destination')
  assert.equal(clean.calls.filter(({ action }) => action === 'aiStart').length, 0)
})

test('AI 页面经 AnyService 轮询后台任务，支持分段的设备也不直连源站，草稿确认前不创建计划', async () => {
  const client = device(service()('background'), new Map(), { cloud: true })
  const page = client.page('ai')
  page.onLoad({})
  await page.onShow()
  page.input(touch({ key: 'text' }, { value: '明天整理房间' }))
  const generating = page.start()
  assert.equal(page.data.job.status, '整理中')
  await generating
  assert.equal(page.data.job.status, '确认草稿')
  assert.ok(page.data.job.rows.length)
  const submission = client.calls.find(({ action }) => action === 'aiStart')
  assert.equal(client.calls.find(({ action }) => action === 'aiStatus').conversationId, submission.conversationId)
  assert.equal(client.d.plans().length, 0)
})
test('大量重复头像不会随着待办数量被重复放入页面数据，计划列表跨页读取', async () => {
  const a = device(service()('test'))
  const bytes = Buffer.alloc(60000)
  Buffer.from('ffd8ff', 'hex').copy(bytes)
  await a.d.saveProfile({ name: '小小', avatarData: bytes.toString('base64') })
  const day = a.d.day(),
    task = { title: '写采购清单', steps: ['列出采购量'], day, time: '14:30' }
  for (let i = 0; i < 12; i++)
    await a.d.call('create', { plan: { title: '采购' + i, kind: 'other', day, tasks: [task, task] } })
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  assert.equal(home.data.plans.length, 12)
  assert.equal(home.data.rows.length, 24)
  assert.equal(Object.keys(home.data.portraits).length, 0)
  home.goTab({ detail: { value: 'plans' } })
  assert.equal(Object.keys(home.data.portraits).length, 1)
  assert(Math.max(...a.sizes) < 200000)
})

test('计划选定日期被新待办沿用，删除前可取消且不会重复提交', async () => {
  const a = device(service()('owner'))
  // 首页不再有手动建计划表单，直接以选定日期创建计划
  const day = a.d.day(3)
  await a.d.mutate('create', {
    plan: { title: '一起准备晚饭', kind: 'party', day, tasks: [] },
  })
  assert.equal(a.d.plans().length, 1)
  const plan = a.d.plans()[0],
    add = a.page('task')
  add.onLoad({ plan: plan.id })
  await add.onShow()
  assert.equal(add.data.form.day, a.d.day(3))
  add.input(touch({ key: 'title' }, { value: '买菜' }))
  add.input(touch({ key: 'time' }, { value: '16:00' }))
  // 连续触发保存只落一条待办，不会重复提交
  await Promise.all([add.save(), add.save()])
  assert.equal(a.d.plans()[0].tasks.length, 1)
  const item = a.page('task')
  item.onLoad({ id: a.d.plans()[0].tasks[0].id })
  await item.onShow()
  assert.equal(item.data.row.time, '16:00')
  item.remove()
  item.dismissQuestion()
  assert.equal(a.d.plans()[0].tasks.length, 1)
  item.remove()
  await item.acceptQuestion()
  assert.equal(a.d.plans()[0].tasks.length, 0)
})
test('邀请中途填写资料后返回原计划，若另一台设备撤回邀请则关闭弹层', async () => {
  const connect = service(),
    first = device(connect('same')),
    other = device(connect('same'))
  const { planId } = await first.d.mutate('create', {
    plan: { title: '家人聚餐', kind: 'party', day: first.d.day(), tasks: [] },
  })
  const plan = first.page('plan')
  plan.onLoad({ id: planId })
  await plan.onShow()
  await plan.show()
  assert.equal(plan.data.question.confirmText, '填写资料')
  plan.acceptQuestion()
  assert(first.nav[0].startsWith('/pages/profile/'))
  await first.d.saveProfile({ name: '飞飞' })
  await plan.onShow()
  assert(plan.data.popup)
  await other.d.sync()
  await other.d.mutate('revoke', { planId, inviteId: plan.ticket.inviteId })
  await plan.onShow()
  assert.equal(plan.ticket, null)
  assert.equal(plan.data.popup, false)
})
test('模拟器显示真机邀请提示，且本机账号不会创建邀请卡', async () => {
  const connect = service()
  for (const local of [false, true]) {
    const client = device(connect('owner'), new Map(), { platform: 'devtools', local })
    const { planId } = await client.d.mutate('create', {
      plan: { title: '周末露营', kind: 'camp', day: client.d.day(), tasks: [] },
    })
    const page = client.page('plan')
    page.onLoad({ id: planId })
    await page.onShow()
    await page.show()
    assert.equal(client.modals[0].title, '请在手机微信邀请')
    assert.equal(page.data.popup, false)
    assert.equal(client.calls.some(({ action }) => action === 'invite'), false)
  }
  const phone = device(connect('guest'), new Map(), { local: true })
  await assert.rejects(phone.d.sync(), /手机需连接局域网联调后端或线上后端/)
  assert.deepEqual(phone.calls, [])
})
test('所有日期与时间均使用 TDesign，前端没有身份切换或预设好友', () => {
  let instances = 0
  for (const name of ['plan', 'task', 'ai', 'home', 'join', 'profile', 'community']) {
    const base = 'miniprogram/pages/' + name + '/index'
    const wxml = read(base + '.wxml') + (['home','plan'].includes(name) ? read('miniprogram/components/tasks.wxml') : '')
    instances += (wxml.match(/<xl-when\b/g) || []).length
    assert.doesNotMatch(wxml, /<picker\b|切换身份|模拟好友|演示好友|模拟用户/)
    if (wxml.includes('<xl-when'))
      assert.equal(JSON.parse(read(base + '.json')).usingComponents['xl-when'], '/components/when/index')
    for (const [, key] of wxml.matchAll(/<(t-[a-z-]+)\b/g))
      assert(JSON.parse(read(base + '.json')).usingComponents[key])
  }
  assert.equal(instances, 13)
  assert.match(read('miniprogram/components/when/index.wxml'), /<t-date-time-picker\b/)
  assert.match(read('miniprogram/pages/plan/index.wxml'), /open-type="share"/)
  assert(!fs.readdirSync(path.join(root, 'miniprogram/assets')).some((src) => /^avatar\d/.test(src)))
})

test('周视图跨年、日期点选与新建入口使用同一天', async () => {
  const a = device(service()('schedule'))
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  home.chooseDay(touch({ day: '2027-01-01' }))
  assert.equal(home.data.week[0].iso, '2026-12-28')
  assert.equal(home.data.week[6].iso, '2027-01-03')
  home.newTask()
  assert.equal(home.data.quick.day, '2027-01-01')
  home.closeQuick()
  const task = a.page('task')
  task.onLoad({ day: '2027-01-01' })
  await task.onShow()
  assert.equal(task.data.form.day, '2027-01-01')
  home.expandDone()
  assert.equal(home.data.expanded, true)
  home.chooseDay(touch({day: '2027-01-02'}))
  assert.equal(home.data.expanded, false)
})

test('首页横滑跨年切周，纵向滚动和短滑不切周，点箭头或回今天可复位', async () => {
  const a = device(service()('week'))
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  home.chooseDay(touch({ day: '2026-12-28' }))
  const swipe = (pageX, pageY) => {
    home.weekStart({ touches: [{ pageX: 100, pageY: 100 }] })
    home.weekEnd({ touches: [], changedTouches: [{ pageX, pageY }], timeStamp: 100 })
  }
  swipe(82, 100)
  swipe(31, 182)
  assert.equal(home.data.date, '2026-12-28')
  swipe(30, 99)
  home.chooseDay({ ...touch({ day: '2026-12-29' }), timeStamp: 105 })
  assert.equal(home.data.date, '2027-01-04')
  home.newTask()
  assert.equal(home.data.quick.day, '2027-01-04')
  home.closeQuick()
  swipe(166, 99)
  assert.equal(home.data.date, '2026-12-28')
  // 箭头翻周与滑动共用 moveWeek
  home.moveWeek(7)
  assert.equal(home.data.date, '2027-01-04')
  home.chooseDay(touch({ day: a.d.day() }))
  assert.equal(home.data.date, a.d.day())
  home.setData({ today: a.d.day(-1), date: a.d.day(-1) })
  await home.onShow()
  assert.equal(home.data.date, a.d.day())
  home.chooseDay(touch({ day: a.d.day(3) }))
  await home.onShow()
  assert.equal(home.data.date, a.d.day(3))
})

test('首页撤销只恢复最后完成的待办，重复点击、更新及切日后不会误改状态', async () => {
  const a = device(service()('undo'))
  const day = a.d.day()
  const { planId } = await a.d.mutate('create', {
    plan: { title: '出行', kind: 'trip', day, tasks: ['收拾背包', '检查车票'].map(title => ({ day, title, time: '', steps: [] })) },
  })
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  const [first, second] = home.data.rows.map(row => touch({ id: row.id }))
  await home.check(first)
  await home.check(second)
  assert.equal(home.data.undo.taskId, second.currentTarget.dataset.id)
  await Promise.all([home.undoDone(), home.undoDone()])
  assert.equal(home.data.leftCount, 1)
  assert.equal(home.data.rows[0].id, second.currentTarget.dataset.id)
  assert.equal(home.data.undo, null)
  await home.check(second)
  await a.d.mutate('toggle', { planId, taskId: first.currentTarget.dataset.id })
  await home.refresh()
  await home.undoDone()
  assert.equal(home.data.leftCount, 1)
  assert.equal(home.data.rows[0].id, first.currentTarget.dataset.id)
  await home.check(first)
  home.chooseDay(touch({ day: a.d.day(1) }))
  assert.equal(home.data.undo, null)
  home.chooseDay(touch({ day }))
  const saving = home.check(second)
  home.onHide()
  await saving
  assert.equal(home.data.undo, null)
})

test('未完成日期圆点、完成分组和恢复待办同步更新', async () => {
  const a = device(service()('tasks'))
  const day = a.d.day()
  const { planId } = await a.d.mutate('create', {
    plan: { title: '一起出发', kind: 'trip', day, tasks: [{ day, title: '带上车票', time: '', steps: [] }] },
  })
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  const today = () => home.data.week.find((v) => v.iso === day)
  assert.equal(today().scheduled, true)
  const event = touch({ id: home.data.rows[0].id })
  await home.check(event)
  assert.equal(today().scheduled, false)
  assert.equal(home.data.leftCount, 0)
  const plan = a.page('plan')
  plan.onLoad({ id: planId })
  await plan.onShow()
  assert.equal(plan.data.expanded, true)
  await plan.check(event)
  await home.refresh()
  assert.equal(today().scheduled, true)
  assert.equal(home.data.leftCount, 1)
})

test('旧主题序号 0 可恢复，六套主题色与白底、浅底及页面底色对比均达 4.5', async () => {
  const cache = new Map()
  const connect = service()('colors')
  const a = device(connect, cache)
  await a.d.sync()
  assert.equal(a.d.db.theme, 3)
  a.d.db.theme = 0
  a.d.save()
  const b = device(connect, cache)
  await b.d.sync()
  assert.equal(b.d.db.theme, 0)
  const luminance = (hex) => hex.slice(1).match(/../g).reduce((total, channel, i) => {
    const c = parseInt(channel, 16) / 255
    const level = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    return total + level * [0.2126, 0.7152, 0.0722][i]
  }, 0)
  for (let i = 0; i < b.d.themes.length; i++) {
    b.d.db.theme = i
    const { accent, soft, pressed, button, active } = b.d.palette()
    // 按下态底色比常态更深；主按钮为白字实底，白字对常态与按下底色都需达标
    assert(luminance(pressed) < luminance(accent))
    for (const bg of [accent, pressed])
      assert((luminance('#FFFFFF') + 0.05) / (luminance(bg) + 0.05) >= 4.5, '#FFFFFF / ' + bg)
    for (const bg of [soft, '#FFFFFF', '#F7F8FA', '#F1F2F6'])
      assert((luminance(bg) + 0.05) / (luminance(accent) + 0.05) >= 4.5, accent + ' / ' + bg)
  }
})


test('常规文字为 11–15px，分区与核心标题统一 16px', () => {
  const routes = JSON.parse(read('miniprogram/app.json')).pages
  const appStyles = read('miniprogram/app.wxss')
  const titles = {
    'pages/plan/index': '{{p.title}}',
    'pages/task/index': '{{row.title}}',
    'pages/join/index': '{{preview.title}}',
  }
  assert.deepEqual(Object.fromEntries(Array.from(appStyles.matchAll(/--text-(caption|small|body|section|display): (\d+)px;/g), ([, role, size]) => [role, Number(size)])), {
    caption: 11, small: 13, body: 15, section: 16, display: 16,
  })
  assert.match(appStyles, /\.focus-title \{ font-size: var\(--text-display\); line-height: var\(--leading-display\)/)
  assert.match(appStyles, /--td-button-primary-color: var\(--paper\);\s*--td-button-primary-text-color: var\(--c\);/)
  assert.match(read('miniprogram/pages/home/index.wxss'), /\.date-title \{ font-size: 16px/)
  for (const path of [...routes, 'components/tasks', 'components/when/index']) {
    const markup = read('miniprogram/' + path + '.wxml')
    assert.equal((markup.match(/focus-title/g) || []).length, titles[path] ? 1 : 0, path)
    if (titles[path]) assert(markup.includes('<xl-expand-text text="' + titles[path] + '"/>'))
  }
  assert.match(read('miniprogram/components/tasks.wxml'), /task-name ellipsis/)
  assert.match(read('miniprogram/components/when/index.wxss'), /--td-picker-item-font-size: var\(--text-body\)/)
})

test('详情文本仅在超出两行时提供展开，换宽或换内容后重新测量', () => {
  let component
  vm.runInNewContext(read('miniprogram/components/expand-text/index.js'), {
    Component: (definition) => { component = definition },
  })
  let height = 44
  const state = {
    ...component.methods,
    data: { ...component.data, text: '待办详情' },
    setData(values, done) { Object.assign(this.data, values); done?.() },
    createSelectorQuery() {
      const selectors = []
      return {
        select(id) { selectors.push(id); return this },
        boundingClientRect() { return this },
        exec(done) {
          assert.deepEqual(selectors, ['#measure-full', '#measure-clamped'])
          done([{ width: 240, height }, { width: 240, height: 44 }])
        },
      }
    },
  }
  component.lifetimes.ready.call(state)
  assert.equal(state.data.hasOverflow, false)
  height = 88
  component.pageLifetimes.resize.call(state)
  assert.equal(state.data.hasOverflow, true)
  state.toggle()
  assert.equal(state.data.expanded, true)
  state.toggle()
  assert.equal(state.data.expanded, false)
  state.toggle()
  state.data.text = '换成另一条很长的待办详情'
  component.observers.text.call(state, state.data.text)
  assert.equal(state.data.expanded, false)
  assert.equal(state.data.hasOverflow, true)
  assert.equal(state.data.measuring, false)
})

test('首页和计划详情复用待办操作，计划内新建保留归属，日期和分享入口在计划摘要', async () => {
  const a = device(service()('list-actions'))
  const { planId } = await a.d.mutate('create', {
    plan: { title: '春游准备', kind: 'school', day: a.d.day(1), tasks: [] },
  })
  const controls = read('miniprogram/components/tasks.wxml')
  for (const page of [a.page('home'), a.page('plan')]) {
    for (const [, fn] of controls.matchAll(/bind:?[a-z]+="(\w+)"/g)) assert.equal(typeof page[fn], 'function', fn)
  }
  const plan = a.page('plan')
  plan.onLoad({ id: planId })
  await plan.onShow()
  plan.newTask()
  assert.equal(plan.data.quick.planId, planId)
  assert.equal(plan.data.quick.day, plan.data.p.iso)
  const markup = read('miniprogram/pages/plan/index.wxml')
  assert.doesNotMatch(markup, /仅你一人|<t-cell\b/)
  const summary = markup.split('计划待办')[0]
  assert.match(summary, /<xl-when custom-trigger label="调整计划日期"/)
  assert.match(summary, /bindtap="show"/)
  assert.match(summary, /bindtap="copy"/)
  assert.match(controls, /bindtap="newTask"/)
})

test('所有页面加载时均有骨架，操作占位不绑定点击事件', () => {
  const skeleton = read('miniprogram/components/skeleton.wxml')
  assert.match(skeleton, /aria-label=/)
  assert.doesNotMatch(skeleton, /bind:?\w+=|catch:?\w+=|<button|<input/)
  for (const scene of ['today', 'plans', 'people', 'me', 'plan', 'join', 'profile', 'task', 'editor', 'ai', 'draft', 'generating'])
    assert(skeleton.includes("scene==='" + scene + "'"), scene)
  for (const page of JSON.parse(read('miniprogram/app.json')).pages) {
    const markup = read('miniprogram/' + page + '.wxml')
    assert.match(markup, /<import src="\.\.\/\.\.\/components\/skeleton\.wxml"/, page)
    assert.match(markup, /<template wx:(?:if|elif)="[^"]+" is="skeleton"/, page)
    assert.doesNotMatch(markup, /<t-loading[^>]*text=/, page)
  }
  assert.match(read('miniprogram/app.wxss'), /@import "\.\/components\/skeleton\.wxss"/)
})

test('首页自动读取账号及已保存的资料，编辑入口仍可使用', async () => {
  const connect = service()('new-profile')
  const first = device(connect)
  const home = first.page('home')
  home.onLoad({ tab: 'me' })
  await home.onShow()
  assert(home.data.self.id)
  assert.equal(home.data.self.hasProfile, false)
  assert.deepEqual(first.nav, [])
  assert(first.calls.every((request) => request.action === 'snapshot'))
  assert(!read('miniprogram/pages/home/index.wxml').includes('open-type="chooseAvatar"'))

  home.profile()
  assert.deepEqual(first.nav, ['/pages/profile/index?id='])
  const editor = first.page('profile')
  await editor.onLoad()
  await editor.save({ detail: { value: { nickname: '小禾' } } })

  const next = device(connect)
  const reopened = next.page('home')
  reopened.onLoad({ tab: 'me' })
  await reopened.onShow()
  assert.equal(reopened.data.self.id, home.data.self.id)
  assert.equal(reopened.data.self.name, '小禾')
  assert.deepEqual(next.nav, [])
})

test('首页首屏与重试显示骨架，刷新已有内容时不重新占位', async () => {
  const main = service()('home-loading')
  let fail = true
  const a = device(async (req) => {
    if (fail) throw Error('offline')
    return main(req)
  })
  for (const tab of ['today', 'plans', 'me']) {
    fail = true
    const home = a.page('home')
    home.onLoad({ tab })
    const first = home.onShow()
    assert.equal(home.data.loading, true)
    assert.equal(home.data.tab, tab)
    await first
    assert.equal(home.data.loading, false)
    assert(home.data.error)
    fail = false
    const retry = home.refresh()
    assert.equal(home.data.loading, true)
    await retry
    assert.equal(home.data.loading, false)
    assert.equal(home.data.error, '')
    const refresh = home.refresh()
    assert.equal(home.data.loading, false)
    await refresh
  }
})

test('待办详情与表单分别加载，编辑中刷新保留未保存输入', async () => {
  const a = device(service()('edit-loading'))
  const day = a.d.day()
  await a.d.mutate('create', {
    plan: { title: '春游', kind: 'school', day, tasks: [{ title: '整理背包', steps: [], day, time: '' }] },
  })
  for (const id of ['', a.d.plans()[0].tasks[0].id]) {
    const task = a.page('task')
    task.onLoad({ id })
    const first = task.onShow()
    assert.equal(task.data.loading, true)
    assert.equal(!!task.data.isNew, !id)
    await first
    assert.equal(task.data.loading, false)
    if (id) task.edit()
    task.input(touch({ key: 'title' }, { value: '尚未保存的内容' }))
    const refresh = task.onPullDownRefresh()
    assert.equal(task.data.loading, false)
    await refresh
    assert.equal(task.data.form.title, '尚未保存的内容')
  }
})

test('计划、邀请和 AI 草稿加载失败后能回到骨架，结束后显示错误或实际内容', async () => {
  for (const name of ['plan', 'join', 'ai']) {
    const a = device(async () => { throw Error('offline') })
    const page = a.page(name)
    page.onLoad({ id: 'draft', planId: 'plan', code: 'code' })
    await page.onShow()
    assert(page.data.error)
    const retry = page.onShow()
    assert.equal(page.data.error, '')
    if (name === 'ai') {
      assert.equal(page.data.loading, true)
      assert.equal(page.data.openingDraft, true)
    } else {
      assert.equal(page.data[name === 'plan' ? 'p' : 'preview'], null)
    }
    await retry
    assert(page.data.error)
    if (name === 'ai') assert.equal(page.data.loading, false)
  }
})

test('三栏导航、消息与伙伴入口、主题和空状态示例', async () => {
  const a = device(service()('simple'))
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  assert.deepEqual(clone(home.data.names), ['今天', '计划', '我的'])
  assert.deepEqual(clone(home.data.filters), ['进行中', '已完成', '待处理'])
  // 示例入口已挪到 AI 页，首页加号直接跳转
  home.ai(touch({}))
  assert.equal(a.nav.at(-1), '/pages/ai/index?id=')
  const ai = a.page('ai')
  ai.onLoad({})
  await ai.onShow()
  ai.example(touch({ i: 3 }))
  assert.match(ai.data.text, /春游/)
  assert.equal(a.d.jobs().length, 0)
  home.goTab({ detail: { value: 'me' } })
  home.panel(touch({ panel: 'theme' }))
  assert.equal(home.data.panel, 'theme')
  home.theme(touch({ id: 1 }))
  assert.equal(home.data.theme, 1)
  assert.equal(home.data.panel, '')
  for (const type of ['messages', 'people']) {
    home.community(touch({ type }))
    assert.equal(a.nav.at(-1), '/pages/community/index?type=' + type)
  }
})

test('底栏外层固定在列表和吸顶栏上方，导航和弹层的安全区只由组件预留', () => {
  const css = read('miniprogram/pages/home/index.wxss') + read('miniprogram/app.wxss')
  const rule = name => css.match(new RegExp('\\.' + name + '\\s*\\{([^}]*)\\}'))[1]
  const layer = name => Number(rule(name).match(/z-index:\s*(\d+)/)[1])
  assert.match(rule('tabs'), /position:\s*fixed/)
  assert.match(rule('section-bar'), /position:\s*sticky/)
  assert(layer('tabs') > layer('section-bar') && layer('section-bar') > layer('draft-swipe'))
  assert.doesNotMatch(rule('tabs') + rule('popup'), /safe-area-inset-bottom/)
  assert.match(read('miniprogram/pages/home/index.wxml'), /<t-tab-bar .*safe-area-inset-bottom="{{true}}"/)
})

test('计划页的草稿独立显示，滑动后刷新、取消和确认删除都保留正确的目标', async () => {
  const a = device(service()('swipe'))
  const home = a.page('home')
  home.onLoad({ tab: 'plans' })
  await home.onShow()
  await a.d.mutate('create', { plan: { title: '正式计划', day: a.d.day(), kind: 'other', tasks: [] } })
  a.d.db.jobs = ['等你回答', '确认草稿', '生成失败'].map((status, i) =>
    ({ id: 'j' + i, user: a.d.me(), status, text: '草稿' + i }))
  home.draw()
  assert.equal(home.data.filter, 0)
  assert.deepEqual(clone(home.data.plans.map(p => p.title)), ['正式计划'])
  home.filter(touch({ i: 2 }))
  assert.equal(home.data.plans.length, 0)
  assert.equal(home.data.jobs.length, 3)
  const drag = (id, dx, dy) => {
    const at = (pageX, pageY) => ({ ...touch({ id }), touches: [{ pageX, pageY }] })
    home.jobTouchStart(at(170, 100))
    home.jobTouchMove(at(170 + dx, 100 + dy))
  }
  drag('j0', -50, 112)
  home.jobTouchEnd()
  assert.equal(home.data.swipeId, '')
  drag('j0', -60, 3)
  home.jobTouchCancel()
  assert.equal(home.data.swipeOffset, 0)
  drag('j0', -60, 3)
  home.jobTouchEnd()
  home.draw()
  assert.equal(home.data.swipeId, 'j0')
  assert.equal(home.data.swipeOffset, -84)
  drag('j1', -75, 2)
  home.jobTouchEnd()
  assert.equal(home.data.swipeId, 'j1')
  home.deleteJob(touch({ id: 'j1' }))
  assert.match(home.data.question.content, /草稿1/)
  assert.equal(home.data.swipeId, '')
  home.dismissQuestion()
  assert.equal(a.d.jobs().length, 3)
  home.deleteJob(touch({ id: 'j1' }))
  home.acceptQuestion()
  home.acceptQuestion()
  assert.equal(home.data.jobs.length, 2)
  assert(!a.d.getJob('j1'))
  drag('j2', 0, 0)
  home.jobTouchEnd()
  home.openJob(touch({ id: 'j2' }))
  assert.equal(a.nav.at(-1), '/pages/ai/index?id=j2')
  home.filter(touch({ i: 0 }))
  assert.equal(home.data.plans.length, 1)
  const json = JSON.parse(read('miniprogram/pages/home/index.json'))
  assert(json.usingComponents['t-dialog'])
  assert.match(read('miniprogram/pages/home/index.wxml'), /<t-dialog .*bind:confirm="acceptQuestion" .*bind:cancel="dismissQuestion"/)
})

test('快速记录仅需名称，可取消、去重、切换日期、选计划和保存更多设置', async () => {
  const a = device(service()('quick'))
  const home = a.page('home')
  home.onLoad({})
  await home.onShow()
  const fill = (key, value) => home.quickInput(touch({ key }, { value }))
  home.newTask()
  fill('title', '  ')
  await home.saveQuick()
  assert(home.data.quick)
  home.closeQuick()
  assert.equal(a.d.plans().length, 0)
  home.newTask()
  fill('title', ' 下班买牛奶 ')
  await Promise.all([home.saveQuick(), home.saveQuick()])
  assert.equal(home.data.quick, null)
  assert.equal(home.data.rows.length, 1)
  assert.equal(home.data.rows[0].title, '下班买牛奶')
  assert.equal(home.data.rows[0].plan, '')
  assert.equal(home.data.plans.length, 0)
  assert.equal(a.d.plans()[0].private, true)
  assert.equal(a.d.plans()[0].tasks[0].owner, a.d.me())
  await home.check(touch({ id: home.data.rows[0].id }))
  assert.equal(home.data.progress, 100)
  const { planId } = await a.d.mutate('create', {
    plan: { title: '露营', kind: 'camp', day: '2027-01-02', tasks: [] },
  })
  home.newTask()
  assert.equal(home.data.quick.options.length, 1)
  home.selectPlan()
  home.choosePlan(touch({ id: planId }))
  home.moreQuick()
  fill('title', '检查帐篷')
  fill('day', '2026-12-31')
  fill('time', '20:00')
  fill('steps', '清点支架\n\n检查防水布')
  fill('note', '别忘记地钉')
  await home.saveQuick()
  assert.equal(home.data.date, '2026-12-31')
  assert.equal(home.data.rows[0].stepCount, 2)
  assert.equal(home.data.rows[0].plan, '露营')
  assert.equal(a.d.findPlan(planId).tasks[0].note, '别忘记地钉')
  assert.equal(home.data.plans[0].preparation, '提前 2 天准备')
  await home.check(touch({ id: home.data.rows[0].id }))
  assert.equal(home.data.plans.length, 0)
  home.filter(touch({ i: 1 }))
  assert.equal(home.data.plans.length, 1)
  assert.equal(home.data.plans[0].id, planId)
})

test('计划详情按日分组，调整计划日期后重新计算准备周期，计划内快速添加保持归属', async () => {
  const a = device(service()('days'))
  const tasks = ['2028-03-02', '2028-03-01', '2028-02-28', '2028-02-28'].map((day, i) =>
    ({ day, title: '步骤' + i, steps: [], time: i === 3 ? '08:00' : '11:00' }))
  const { planId } = await a.d.mutate('create', {
    plan: { title: '郊游', day: '2028-03-01', kind: 'trip', tasks },
  })
  const plan = a.page('plan')
  plan.onLoad({ id: planId })
  await plan.onShow()
  assert.equal(plan.data.p.preparation, '提前 2 天准备')
  assert.equal(plan.data.rows[0].time, '08:00')
  assert.deepEqual(plan.data.rows.map((r) => r.section), ['提前 2 天', undefined, '计划当天', '计划后 1 天'])
  await plan.date({ detail: { value: '2028-03-02' } })
  assert.equal(plan.data.p.preparation, '提前 3 天准备')
  plan.newTask()
  assert.equal(plan.data.quick.day, '2028-03-02')
  plan.quickInput(touch({ key: 'title' }, { value: '集合' }))
  await plan.saveQuick()
  assert.equal(plan.data.rows.length, 5)
  assert.equal(plan.data.quick, null)
  assert.equal(a.d.plans().length, 1)
})
