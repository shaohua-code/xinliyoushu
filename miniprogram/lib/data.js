const conf = require('../api-config')
const backend = require('./backend')
const notify = require('./notify')
// Keep theme indexes stable for saved preferences.
const palettes = [
  { name: '珊瑚红', accent: '#AC4845', soft: '#FFF5F3', mark: '#F19083', button: '#FFE0DA', active: '#FFD0C8', pressed: '#873A36' },
  { name: '晴空蓝', accent: '#3964A6', soft: '#F2F7FF', mark: '#80ACE7', button: '#DBEBFF', active: '#CADFFF', pressed: '#30568B' },
  { name: '松石绿', accent: '#227567', soft: '#EFF9F6', mark: '#62BEAA', button: '#D1F1E8', active: '#BDE8DC', pressed: '#215F55' },
  { name: '丁香紫', accent: '#72559F', soft: '#F8F5FF', mark: '#AF98DE', button: '#EBE3FF', active: '#DFD2FF', pressed: '#5B4287' },
  { name: '莓果粉', accent: '#A14570', soft: '#FFF3F8', mark: '#DE8FB4', button: '#FBE0EE', active: '#F9CEE3', pressed: '#84375C' },
  { name: '暖阳橙', accent: '#995722', soft: '#FFF7EB', mark: '#EDAD65', button: '#FFE8C7', active: '#FFDBAC', pressed: '#794219' },
]
const defaultTheme = 3
const colors = palettes.map((p) => p.mark)
const themes = palettes.map((p) => p.name)
function themeColors(index) {
  const { accent, soft, mark, button, active, pressed } = palettes[index] || palettes[defaultTheme]
  return { accent, soft, mark, button, active, pressed }
}
const pad = (n) => (n < 10 ? '0' + n : String(n))
function day(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
}
function dateLabel(date) {
  const [y, m, d] = date.split('-').map(Number)
  return m + '月' + d + '日 周' + '日一二三四五六'[new Date(y, m - 1, d).getDay()]
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9)
const toast = (title) => wx.showToast({ title, icon: 'none' })
const go = (page, id = '') => wx.navigateTo({ url: '/pages/' + page + '/index?id=' + id })
const home = (tab = 'today') => wx.reLaunch({ url: '/pages/home/index?tab=' + tab })
function ask(page, title, content, confirmText, action) {
  page.answerAction = action
  page.setData({ question: { title, content, confirmText } })
}
const dialog = {
  acceptQuestion() {
    const action = this.answerAction
    this.dismissQuestion()
    if (action) return action()
  },
  dismissQuestion() {
    this.answerAction = null
    this.setData({ question: null })
  },
}
function task(title, owner, due, time, steps, note = '') {
  return {
    id: uid(),
    title,
    owner,
    day: due,
    time,
    note,
    done: false,
    request: null,
    steps: steps.map((text) => ({ text, done: false })),
  }
}

const db = { me: '', plans: [], users: [], theme: defaultTheme, jobs: [], inputs: {} }
const me = () => db.me
const key = () => ['xinli-v3', backend.scope, db.me].join(':')
const save = () => {
  if (!db.me) return
  try {
    wx.setStorageSync(key(), { theme: db.theme, jobs: db.jobs, inputs: db.inputs })
  } catch {
    toast('设备存储空间不足，草稿暂未保存')
  }
}
const user = (id) =>
  db.users.find((u) => u.id === id) || {
    id,
    name: id === -1 ? '待认领' : '微信用户',
    avatar: '',
    hasProfile: false,
  }
const name = (id) => user(id).name
const person = (id) => ({ id, name: name(id) })
// Keep a single copy of each portrait in a page, even for long task lists.
function paintAvatars(page, ids) {
  const previous = page.data.portraits || {}
  let batch = {},
    count = 0
  for (const id of new Set(ids)) {
    if (id === -1) continue
    const key = 'u' + id,
      src = avatar(id)
    if (previous[key] === src) continue
    batch['portraits.' + key] = src
    if (++count === 6) {
      page.setData(batch)
      batch = {}
      count = 0
    }
  }
  if (count) page.setData(batch)
}
const avatar = (id) => user(id).avatar || ''
const palette = () => ({
  ...themeColors(db.theme),
  me: me(),
  self: user(me()),
})
let seq = 0,
  applied = 0,
  restored = false,
  token = '',
  loggingIn = null
const authKey = () => ['xinli-token-v2', backend.scope].join(':')
// 快照同时绑定环境、服务和登录凭证，禁止跨账号或鉴权失败时恢复旧资料。
const snapshotKey = () => ['xinli-snapshot-v2', backend.scope].join(':')
async function request(path, data, authenticated = true) {
  const response = await backend.send(path, data, authenticated && token ? { Authorization: 'Bearer ' + token } : {})
  let body = response.data || {}
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch { body = {} }
  }
  if (response.statusCode >= 200 && response.statusCode < 300 && body?.ok) return body
  const error = Error(body?.message || (backend.cloud && response.statusCode === 403
    ? '云服务访问未通过，请检查服务接入配置' : '服务器暂时不可用，请稍后重试'))
  error.status = response.statusCode
  throw error
}
function login(force = false) {
  if (loggingIn) return loggingIn
  loggingIn = authenticate(force).finally(() => { loggingIn = null })
  return loggingIn
}
// 订阅消息需要微信 openid。用户已有缓存会话时，订阅授权后刷新一次登录，
// 让服务端补齐 openid，不改变当前页面的业务登录状态。
const refreshSession = () => login(true)
async function authenticate(force) {
  backend.initialize()
  if (conf.local) {
    const platform = wx.getDeviceInfo?.()?.platform
    if (platform && platform !== 'devtools')
      throw Error('手机需连接局域网联调后端或线上后端，请联系发起人')
  }
  if (force) token = ''
  if (!force && !token) {
    try {
      token = wx.getStorageSync(authKey()) || ''
    } catch {
      token = ''
    }
  }
  if (token) return
  const result = conf.local
    ? await request('/api/auth/local', {}, false)
    : await new Promise((resolve, reject) => {
        wx.login({ success: resolve, fail: () => reject(Error('微信登录未完成，请稍后重试')) })
      }).then(({ code }) => {
        if (!code) throw Error('微信登录未完成，请重试')
        return request('/api/auth/login', { code }, false)
      })
  if (typeof result.token !== 'string' || !result.token) throw Error('登录未完成，请稍后重试')
  token = result.token
  try {
    wx.setStorageSync(authKey(), token)
  } catch {}
}
async function call(action, params = {}) {
  await login()
  const usedToken = token
  try {
    const result = await request('/api/data', { ...params, action })
    return result.data
  } catch (err) {
    if (err.status === 401) {
      forgetSession(usedToken)
      await login(true)
      const refreshedToken = token
      try {
        const result = await request('/api/data', { ...params, action })
        return result.data
      } catch (retryError) {
        if (retryError.status === 401) forgetSession(refreshedToken)
        throw retryError
      }
    }
    console.error('xinli request failed', err.message)
    throw err
  }
}
function forgetSession(expected) {
  if (token !== expected) return
  token = ''
  for (const storageKey of [authKey(), snapshotKey()]) {
    try { wx.removeStorageSync(storageKey) } catch {}
  }
}
// 应用一份快照；仅在账号变化或首次加载时恢复本机偏好并重启 AI 任务跟踪
function applySnapshot(snapshot) {
  const changed = snapshot.me !== me() || !restored
  const { conversations, ...account } = snapshot
  Object.assign(db, account)
  if (changed) {
    restored = true
    let local
    try {
      local = wx.getStorageSync(key())
      if (!local && !backend.cloud) local = wx.getStorageSync(['xinli-v2', conf.baseUrl, db.me].join(':'))
    } catch {}
    db.jobs = (local?.jobs || []).map((job) => {
      if (job.status !== '整理中' || job.generationId || job.conversationId) return job
      return job.ask
        ? { ...job, status: '等你补充' }
        : { ...job, status: '生成失败', error: '上次生成已中断，请重新生成' }
    })
    db.inputs = local?.inputs || {}
    db.theme = Number.isInteger(local?.theme) && colors[local.theme] ? local.theme : defaultTheme
    for (const job of jobs()) {
      if (job.status === '整理中' && !job.conversationId) void followGeneration(job)
    }
  }
  // 本地编辑优先保留。清空缓存或另一设备推进了轮次时，从后端取回最新表单或草稿。
  for (const item of conversations || []) {
    const job = getJob(item.id)
    if (!job) {
      db.jobs.push({ id: item.id, conversationId: item.id, user: me(), text: item.text,
        messages: [], values: {}, turnId: item.turnId, status: '整理中' })
    } else if (!job.pendingTurn && !following.has(job) && job.turnId !== item.turnId) {
      job.status = '整理中'
      delete job.retryTurn
    }
  }
  for (const job of jobs()) {
    if (Array.isArray(conversations) && job.conversationId && !job.durable && job.status === '生成失败' &&
        !conversations.some((item) => item.id === job.id)) {
      job.expired = false
      job.error = '旧版对话已中断，重试可接着上次的描述和回答生成'
      job.restoreLegacy = true
    }
    if (job.conversationId && (job.status === '整理中' || job.disconnected))
      void followConversation(job, job.pendingTurn)
  }
}

function hydrateSnapshot() {
  let cached
  try {
    cached = wx.getStorageSync(snapshotKey())
  } catch {}
  if (!token || cached?.session !== token || !cached.data?.me || !Array.isArray(cached.data.plans)) return false
  applySnapshot(cached.data)
  return true
}

async function sync() {
  const request = ++seq
  try {
    const snapshot = await call('snapshot')
    if (request < applied) return
    applied = request
    applySnapshot(snapshot)
    try {
      wx.setStorageSync(snapshotKey(), { session: token, data: snapshot })
    } catch {}
  } catch (error) {
    // 网络失败且本会话还没有任何数据时，回退到上次的缓存快照，避免整页报错
    if (!error.transport || db.me || !hydrateSnapshot()) throw error
  }
}
const ready = () => (db.me ? Promise.resolve() : sync())
async function mutate(action, fields = {}) {
  const p = findPlan(fields.planId)
  if (p && fields.rev === undefined) fields = { ...fields, rev: p.rev }
  const result = await call(action, fields)
  try {
    await sync()
  } catch {
    toast('已提交，请下拉刷新查看结果')
  }
  return result
}
const saveProfile = (fields) => mutate('profile', fields)
const plans = () => db.plans
const findPlan = (id) => plans().find((p) => p.id === id)
const jobs = () => db.jobs.filter((j) => j.user === me())
const getJob = (id) => jobs().find((j) => j.id === id)
function locate(id) {
  for (const p of plans()) {
    const t = p.tasks.find((i) => i.id === id)
    if (t) return { t, p }
  }
  return {}
}
const editable = (p, t) => p.owner === me() || t.owner === me()
// ISO calendar dates are compared in UTC to avoid 23/25-hour days at DST transitions.
function leadDays(start, target) {
  return (Date.parse(target + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000
}
function preparation(tasks, target) {
  if (!target || !tasks.length) return ''
  const first = tasks.reduce((earliest, t) => t.day < earliest ? t.day : earliest, target)
  const days = leadDays(first, target)
  return days ? '提前 ' + days + ' 天准备' : ''
}
// 现有封面素材白名单：未知或缺失的类型回退到 other，避免列表出现裂图空白
const covers = ['camp', 'trip', 'party', 'school', 'other']
const presentPlan = (p) => {
  const count = p.tasks.length,
    done = p.tasks.filter((t) => t.done).length
  return {
    id: p.id,
    title: p.title,
    day: dateLabel(p.day),
    isHost: p.owner === me(),
    personal: !!p.private,
    iso: p.day,
    preparation: preparation(p.tasks, p.day),
    unclaimed: p.tasks.filter((t) => !t.done && t.owner === -1).length,
    host: name(p.owner),
    cover: '/assets/' + (covers.includes(p.kind) ? p.kind : 'other') + '.png',
    note: p.note,
    members: p.members.map(person),
    done,
    count,
    progress: count ? Math.round((100 * done) / count) : 0,
  }
}
function taskSummary(p, t) {
  const { steps, note, avatar, ...row } = presentTask(p, t)
  return { ...row, plan: p.private ? '' : row.plan, stepCount: steps.length, shared: p.members.length > 1 }
}
function presentTask(p, t) {
  const date = t.day === day() ? '今天' : dateLabel(t.day)
  return {
    id: t.id,
    title: t.title,
    plan: p.title,
    day: t.day,
    owner: t.owner,
    who: name(t.owner),
    avatar: t.owner !== -1 ? avatar(t.owner) : '',
    due: date + ' ' + (t.time || '全天'),
    time: t.time || '全天',
    steps: t.steps,
    note: t.note,
    done: t.done,
    can: editable(p, t),
    checked: t.steps.filter((s) => s.done).length,
    waiting: !!t.request,
    receiver: !!t.request && t.request.to === me(),
    recipient: t.request ? name(t.request.to) : '',
    from: t.request ? name(t.request.from) : '',
  }
}

function notifications() {
  const rows = []
  for (const p of plans()) {
    if (p.owner === me())
      for (const link of p.invites)
        if (link.by)
          rows.push({
            id: link.id,
            planId: p.id,
            kind: 'review',
            from: person(link.by),
            title: p.title,
            sub: dateLabel(p.day),
          })
    for (const t of p.tasks)
      if (t.request?.to === me())
        rows.push({
          id: t.id,
          planId: p.id,
          kind: 'transfer',
          from: person(t.request.from),
          title: t.title,
          sub: p.title,
        })
  }
  return rows
}
const jobListeners = new Set()
function onJobsChanged(listener) {
  jobListeners.add(listener)
  return () => jobListeners.delete(listener)
}

function saveJobs() {
  save()
  for (const listener of jobListeners) listener()
}

function addConversation(text) {
  const id = uid()
  const j = {
    id,
    user: me(),
    text,
    status: '整理中',
    messages: [{ role: 'user', content: text }],
    form: null,
    values: {},
    conversationId: id,
    turnId: uid(),
  }
  db.jobs.unshift(j)
  db.inputs[me()] = ''
  const pending = { action: 'aiStart', conversationId: id, turnId: j.turnId, text, today: day() }
  return { job: j, done: followConversation(j, pending) }
}

function applyDraft(j, draft) {
  const mine = new Set((j.rows || []).filter((row) => row.owner === me()).map((row) => row.day + row.title))
  j.title = draft.title
  j.date = draft.day
  j.kind = draft.kind
  j.source = draft.source
  j.summary = draft.summary || ''
  j.form = null
  j.rows = draft.tasks.map((t) => ({
    ...task(t.title, mine.has(t.day + t.title) ? me() : -1, t.day, t.time, t.steps, t.note),
    picked: true,
  }))
  j.status = '确认草稿'
}

const waitForConversation = () => new Promise((resolve) => setTimeout(resolve, 1200))
const following = new Set()
function watchProgress(job) {
  if (backend.cloud || !wx.canIUse?.('RequestTask.onChunkReceived')) return waitForConversation()
  return new Promise((resolve) => {
    let buffer = ''
    let received = false
    const request = wx.request({
      url: conf.baseUrl + '/api/data',
      method: 'POST', enableChunked: true, timeout: 16000, dataType: 'text',
      header: { Authorization: 'Bearer ' + token },
      data: { action: 'aiWatch', conversationId: job.conversationId },
      complete: () => resolve(received ? undefined : waitForConversation()),
    })
    request.onChunkReceived(({ data }) => {
      if (getJob(job.id) !== job) return request.abort()
      for (const byte of new Uint8Array(data)) buffer += String.fromCharCode(byte)
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        let result
        try { result = JSON.parse(line) } catch { continue }
        received = true
        if (result.turnId !== job.turnId || result.status !== 'running') continue
        job.events = result.events
        job.preview = result.preview || null
        for (const listener of jobListeners) listener()
      }
    })
  })
}

async function followConversation(j, pending) {
  if (following.has(j) || getJob(j.id) !== j) return
  following.add(j)
  j.pendingTurn = pending
  if (pending) j.startedAt = Date.now()
  j.status = '整理中'
  j.error = ''
  j.disconnected = false
  j.expired = false
  j.preview = null
  j.form = null
  saveJobs()
  try {
    let networkFailures = 0
    while (getJob(j.id) === j) {
      let result
      try {
        result = j.pendingTurn
          ? await call(j.pendingTurn.action, j.pendingTurn)
          : await call('aiStatus', { conversationId: j.conversationId })
      } catch (error) {
        if (error.status === 410 && !j.durable && !j.restoreLegacy) {
          j.restoreLegacy = true
          j.pendingTurn = resumeLegacy(j)
          save()
          continue
        }
        if (!error.transport || ++networkFailures >= 3) throw error
        await waitForConversation()
        continue
      }
      if (getJob(j.id) !== j) return
      networkFailures = 0
      const submitted = !!j.pendingTurn
      delete j.pendingTurn
      j.turnId = result.turnId
      j.startedAt = result.startedAt || j.startedAt
      if (result.startedAt) {
        j.durable = true
        delete j.restoreLegacy
      }
      j.messages = result.messages
      j.events = result.events || []
      j.preview = result.preview || null
      // 需要补充信息时保存表单，由页面按字段渲染，用户一次填完再提交
      if (result.status === 'form') {
        j.form = result.form
        j.values = {}
        j.extraNote = ''
        j.status = '等你回答'
        return
      }
      if (result.status === 'completed') {
        applyDraft(j, result.draft)
        return
      }
      if (result.status === 'failed') {
        j.retryTurn = true
        throw Error(result.message || 'AI 暂时不可用，请稍后重试')
      }
      if (result.status !== 'running') throw Error('AI 返回了无法识别的状态')
      if (submitted || j.preview || j.events.length) saveJobs()
      await watchProgress(j)
    }
  } catch (error) {
    if (getJob(j.id) !== j) return
    j.status = '生成失败'
    j.error = error.message || 'AI 暂时不可用，请稍后重试'
    j.expired = error.status === 410
    j.disconnected = !!error.transport || error.status === 409
    if (error.status === 409) delete j.pendingTurn
  } finally {
    following.delete(j)
    if (getJob(j.id) === j) saveJobs()
  }
}

// 提交表单：每个字段的回答连同字段名称拼成一句话发给 AI，并按字段名附上结构化的回答
function replyConversation(j, note = '') {
  if (j.status !== '等你回答' || getJob(j.id) !== j) return
  const fields = j.form?.fields || []
  const valueOf = (field) => String(j.values[field.key] || '').trim()
  const missing = fields.find((field) => !field.optional && !valueOf(field))
  if (missing) return toast('请填写「' + missing.label.replace(/[？?]$/, '') + '」')
  for (const field of fields) {
    const value = valueOf(field)
    if (!value || field.options?.includes(value)) continue
    if (field.key === 'people' && field.control === 'number' && !/^[1-9]\d{0,3}$/.test(value))
      return toast('请填写 1 至 9999 的整数人数')
    if (field.key === 'budget' && field.control === 'number' && !/^\d{1,8}(\.\d{1,2})?$/.test(value))
      return toast('请检查预算金额')
  }
  const { startDate, endDate } = j.values
  if (/^\d{4}-/.test(startDate) && /^\d{4}-/.test(endDate) && endDate < startDate)
    return toast('返回日期不能早于出发日期')
  const parts = fields.flatMap((field) => {
    const value = valueOf(field)
    return value ? [field.label.replace(/[？?]$/, '') + '：' + value] : []
  })
  if (note.trim()) parts.push('补充说明：' + note.trim())
  const answer = parts.join('；') || '其余信息请帮我估算，直接生成'
  if (answer.length > 600) return toast('补充内容有点长，请精简后再发送')
  j.messages = [...j.messages, { role: 'user', content: answer }]
  // 只提交填写了的字段
  const filled = Object.fromEntries(fields.map((field) => [field.key, valueOf(field)]).filter(([, value]) => value))
  return followConversation(j, {
    action: 'aiReply', conversationId: j.conversationId, turnId: j.turnId, nextTurnId: uid(), answer, fields: filled,
  })
}

function resumeLegacy(j) {
  const answers = (j.messages || []).filter((message) => message.role === 'user').slice(1).map((message) => message.content)
  return { action: 'aiStart', conversationId: j.conversationId, turnId: j.turnId, today: day(), text: j.text, answers }
}

function retryConversation(j) {
  if (j.status !== '生成失败' || j.expired) return
  const pending = j.restoreLegacy ? resumeLegacy(j) : j.pendingTurn || (j.retryTurn && {
    action: 'aiRetry', conversationId: j.conversationId, turnId: j.turnId, nextTurnId: uid(),
  })
  delete j.retryTurn
  return followConversation(j, pending || undefined)
}
// 草稿确认阶段提交修改意见：连同用户当前看到的草稿一起交给 AI，重新生成后替换现有草稿
function reviseConversation(j, text) {
  if (j.status !== '确认草稿' || getJob(j.id) !== j) return
  // 用户取消勾选的待办不再交给 AI；全部取消时按全部待办处理
  const rows = j.rows.filter((row) => row.picked)
  const draft = {
    title: j.title,
    summary: j.summary,
    kind: j.kind,
    day: j.date,
    tasks: (rows.length ? rows : j.rows).map((row) => ({
      title: row.title,
      day: row.day,
      time: row.time,
      note: row.note,
      steps: row.steps.map((step) => step.text),
    })),
  }
  j.messages = [...j.messages, { role: 'user', content: text }]
  return followConversation(j, {
    action: 'aiRevise', conversationId: j.conversationId, turnId: j.turnId, nextTurnId: uid(), text, draft,
  })
}
// 对话里在提问之后的回答写进计划备注；修改草稿的意见和发给 AI 的草稿原文不计入
function conversationNotes(j) {
  const messages = Array.isArray(j.messages) ? j.messages : []
  return messages.flatMap((message, index) => {
    const before = messages[index - 1]
    return message.role === 'user' && index && before.role === 'assistant' && !before.internal
      ? [message.content]
      : []
  })
}
function generate(j) {
  if (j.status === '整理中' || getJob(j.id) !== j) return
  if (!j.date || j.date < day()) {
    j.status = '等你补充'
    saveJobs()
    return toast('请选择今天或以后的日期')
  }
  j.generationId = uid()
  j.generationStarted = Date.now()
  j.status = '整理中'
  j.ask = false
  j.error = ''
  saveJobs()
  const { text, date: planDay, count, budget, mode } = j
  return followGeneration(j, { text, today: day(), planDay, count, budget, mode })
}

const waitForGeneration = () => new Promise((resolve) => setTimeout(resolve, 2000))
async function followGeneration(j, input) {
  const jobId = j.generationId
  try {
    let job
    let networkFailures = 0
    while (getJob(j.id) === j && Date.now() < j.generationStarted + 180000) {
      try {
        job = input
          ? await call('generatePlan', { ...input, jobId })
          : await call('generationStatus', { jobId })
        input = null
        networkFailures = 0
      } catch (error) {
        if (!error.transport || ++networkFailures >= 3) throw error
        await waitForGeneration()
        continue
      }
      if (job.status !== 'running') break
      await waitForGeneration()
    }
    if (getJob(j.id) !== j) return
    if (job?.status !== 'completed') throw Error(job?.message || '生成超时，请重新生成')
    applyDraft(j, job.draft)
  } catch (error) {
    if (getJob(j.id) !== j) return
    j.status = '生成失败'
    j.error = error.message || '生成失败，请稍后重试'
  }
  delete j.generationId
  delete j.generationStarted
  saveJobs()
}
function drop(id, published = false) {
  const job = getJob(id)
  if (!published && job?.conversationId) {
    void call('aiDrop', { conversationId: job.conversationId }).catch(() => toast('移除未同步，联网后请重试'))
  }
  db.jobs = db.jobs.filter((j) => j.id !== id || j.user !== me())
  save()
}

async function publish(j) {
  const tasks = j.rows
    .filter((t) => t.picked)
    .map((t) => ({
      title: t.title,
      day: t.day,
      time: t.time,
      note: t.note,
      owner: t.owner === me() ? me() : -1,
      steps: t.steps.map((s) => s.text),
    }))
  // 对话中补充的回答和原始描述一起留在计划备注里
  const note = [j.summary, j.text, ...conversationNotes(j), j.mode, j.count ? j.count + ' 人' : '', j.budget ? '预算 ' + j.budget + ' 元' : '']
    .filter(Boolean)
    .join(' · ')
    .slice(0, 1600)
  const r = await mutate('create', { conversationId: j.conversationId, plan: { title: j.title, kind: j.kind, day: j.date, tasks, note } })
  drop(j.id, true)
  return { id: r.planId }
}
module.exports = {
  db,
  localMode: !!conf.local,
  colors,
  defaultColors: themeColors(defaultTheme),
  themes,
  day,
  dateLabel,
  save,
  toast,
  ask,
  dialog,
  go,
  home,
  me,
  name,
  user,
  person,
  paintAvatars,
  taskSummary,
  leadDays,
  preparation,
  palette,
  plans,
  findPlan,
  locate,
  editable,
  presentPlan,
  presentTask,
  notifications,
  jobs,
  getJob,
  followConversation,
  addConversation,
  replyConversation,
  retryConversation,
  reviseConversation,
  onJobsChanged,
  generate,
  drop,
  publish,
  ready,
  call,
  refreshSession,
  mutate,
  sync,
  saveProfile,
}
