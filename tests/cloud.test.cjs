'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const root = path.join(__dirname, '..', 'miniprogram')
const config = { transport: 'anyservice', env: 'production-test', service: 'xinliprod', local: false }
const snapshot = (me) => ({ me, plans: [], users: [], conversations: [] })
const reply = (data, statusCode = 200) => ({ statusCode, data })
function client(handler, { conf = config, cache = new Map(), loginCode = 'wx-code' } = {}) {
  const requests = [], initialized = [], http = []
  let logins = 0
  const wx = {
    cloud: {
      init: (options) => initialized.push(options),
      callContainer: async (options) => {
        requests.push(options)
        return handler(options)
      },
    },
    request: (options) => {
      http.push(options)
      Promise.resolve(handler({ ...options, path: new URL(options.url).pathname })).then(options.success, options.fail)
    },
    login: ({ success }) => { logins++; setImmediate(() => success({ code: loginCode })) },
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getStorageSync: (key) => cache.get(key),
    setStorageSync: (key, value) => cache.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: (key) => cache.delete(key),
    showToast() {},
  }
  const modules = { '../api-config': conf, './planner': require('../miniprogram/lib/planner') }
  const context = { wx, require: (name) => modules[name], console: { error() {} }, setTimeout: setImmediate }
  const load = (file) => {
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { ...context, module })
    return module.exports
  }
  const backend = modules['./backend'] = load('lib/backend.js')
  const data = load('lib/data.js')
  return { data, backend, requests, initialized, http, wx, logins: () => logins, cache }
}

test('AnyService 初始化一次，真实微信 code 登录，后续请求保留 Bearer 且不携带源站密码', async () => {
  const c = client(({ path, data }) => path === '/api/auth/login'
    ? reply({ ok: true, token: 'session-one' })
    : reply({ ok: true, data: snapshot('user-one') }))
  await Promise.all([c.data.sync(), c.data.sync()])
  assert.equal(c.initialized.length, 1)
  assert.equal(c.logins(), 1)
  assert.equal(c.requests.filter(r => r.path === '/api/auth/login').length, 1)
  assert.equal(c.requests[0].data.code, 'wx-code')
  for (const r of c.requests) {
    assert.equal(r.config.env, config.env)
    assert.equal(r.header['X-WX-SERVICE'], 'tcbanyservice')
    assert.equal(r.header['X-AnyService-Name'], 'xinliprod')
    assert.equal(r.method, 'POST')
    assert.equal(r.timeout, 15000)
    assert(!('X-AnyService-Authorization' in r.header))
    if (r.path === '/api/data') assert.equal(r.header.Authorization, 'Bearer session-one')
    else assert(!r.header.Authorization)
  }
  assert.equal(c.http.length, 0)
  assert.equal(c.data.me(), 'user-one')
})

test('云环境不可用或配置错误时不回退到源站或本地模拟登录', async () => {
  const c = client(() => { throw Error('Must not send') })
  c.wx.cloud = undefined
  await assert.rejects(c.data.sync(), /升级微信/)
  assert.equal(c.http.length, 0)
  const invalid = client(() => {}, { conf: { ...config, local: true } })
  await assert.rejects(invalid.data.sync(), /云环境和服务标识/)
  assert.equal(invalid.requests.length, 0)
})

test('SDK 超时保留网络错误标记，源站 403 不作为网络错误重试且不展示 HTML', async () => {
  const c = client(() => { throw { errMsg: 'callContainer:fail timeout' } })
  await assert.rejects(c.data.sync(), e => e.transport && /超时/.test(e.message))
  const denied = client(() => reply('<html>Forbidden</html>', 403))
  await assert.rejects(denied.data.sync(), e => e.status === 403 && !e.transport && /服务接入配置/.test(e.message))
  assert.equal(denied.requests.length, 1)
})

test('环境、服务和本地模式分别隔离缓存，不沿用其他后端的 Token 或草稿', async () => {
  const cache = new Map()
  const handler = ({ path }) => path === '/api/auth/login'
    ? reply({ ok: true, token: 'session' }) : reply({ ok: true, data: snapshot('same-user') })
  const first = client(handler, { cache })
  await first.data.sync()
  first.data.db.inputs['same-user'] = '生产草稿'
  first.data.save()
  const same = client(handler, { cache })
  await same.data.sync()
  assert.equal(same.logins(), 0)
  assert.equal(same.data.db.inputs['same-user'], '生产草稿')
  for (const conf of [{ ...config, env: 'another-env' }, { ...config, service: 'another_service' }, { baseUrl: 'http://127.0.0.1:3000', local: true }]) {
    const other = client(({ path }) => path.startsWith('/api/auth/')
      ? reply({ ok: true, token: 'other-session' }) : reply({ ok: true, data: snapshot('same-user') }), { cache, conf })
    await other.data.sync()
    assert.equal(other.data.db.inputs['same-user'], undefined)
    if (conf.transport) assert.equal(other.logins(), 1)
    else assert(other.http[0].url.endsWith('/api/auth/local'))
  }
})

test('无网络时仅恢复同一登录凭证的快照，换账号或服务端拒绝访问时不恢复', async () => {
  const cache = new Map()
  const online = client(({ path }) => path === '/api/auth/login'
    ? reply({ ok: true, token: 'session-one' }) : reply({ ok: true, data: snapshot('user-one') }), { cache })
  await online.data.sync()
  const offline = client(() => { throw Error('offline') }, { cache })
  await offline.data.sync()
  assert.equal(offline.data.me(), 'user-one')
  const authKey = [...cache.keys()].find(k => k.startsWith('xinli-token-v2:'))
  cache.set(authKey, 'session-two')
  const otherAccount = client(() => { throw Error('offline') }, { cache })
  await assert.rejects(otherAccount.data.sync(), e => e.transport)
  assert.equal(otherAccount.data.me(), '')
  cache.set(authKey, 'session-one')
  const denied = client(() => reply({ ok: false, message: '权限不足' }, 403), { cache })
  await assert.rejects(denied.data.sync(), /权限不足/)
  assert.equal(denied.data.me(), '')
})

test('会话过期自动重新微信登录一次，401 请求通过认证后才提交业务', async () => {
  const cache = new Map()
  let authenticatedWrites = 0
  const c = client(({ path, header, data }) => {
    if (path === '/api/auth/login') return reply({ ok: true, token: 'fresh-session' })
    if (header.Authorization === 'Bearer expired-session') return reply({ ok: false, message: '登录状态已失效' }, 401)
    if (data.action === 'snapshot') return reply({ ok: true, data: snapshot('user') })
    authenticatedWrites++
    return reply({ ok: true, data: { saved: true } })
  }, { cache })
  cache.set('xinli-token-v2:' + c.backend.scope, 'expired-session')
  await c.data.mutate('profile', { name: '小圆' })
  assert.equal(authenticatedWrites, 1)
  assert.equal(c.logins(), 1)
  assert.equal(c.data.me(), 'user')
})

test('重新登录后仍然 401 时不循环重试、不恢复旧快照', async () => {
  const c = client(({ path }) => path === '/api/auth/login'
    ? reply({ ok: true, token: 'rejected-session' }) : reply({ ok: false, message: '登录状态已失效' }, 401))
  await assert.rejects(c.data.sync(), e => e.status === 401)
  assert.equal(c.logins(), 2)
  assert.equal(c.requests.filter(r => r.path === '/api/data').length, 2)
  assert.equal(c.data.me(), '')
  assert(!c.cache.has('xinli-token-v2:' + c.backend.scope))
})

test('微信登录未返回 code 时提示重试，不发送无效登录请求', async () => {
  const c = client(() => { throw Error('Should not send') }, { loginCode: '' })
  await assert.rejects(c.data.sync(), /微信登录未完成/)
  assert.equal(c.requests.length, 0)
})

test('原有 HTTP 模式可继续本地登录，不初始化 CloudBase', async () => {
  const c = client(({ path }) => path === '/api/auth/local'
    ? reply({ ok: true, token: 'local-session' }) : reply({ ok: true, data: snapshot('local-user') }),
  { conf: { baseUrl: 'http://127.0.0.1:3000', local: true } })
  await c.data.sync()
  assert.equal(c.initialized.length, 0)
  assert.equal(c.requests.length, 0)
  assert.equal(c.http[0].url, 'http://127.0.0.1:3000/api/auth/local')
  assert.equal(c.data.me(), 'local-user')
})
