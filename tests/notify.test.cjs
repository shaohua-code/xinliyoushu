'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const { createNotifyService } = require('../server/services/notify')
const { createApp } = require('../server/app')

const templateId = require('../miniprogram/api-config').notifyTemplateId

test('用户点保存时立即请求订阅授权，同意后再登记可发送额度', async () => {
  let success
  const calls = []
  const backendCalls = []
  const wx = {
    requestSubscribeMessage(options) {
      calls.push('requestSubscribeMessage')
      assert.equal(options.tmplIds.length, 1)
      assert.equal(options.tmplIds[0], templateId)
      success = options.success
    },
  }
  const exports = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/lib/notify.js'), 'utf8'), {
    wx,
    module: exports,
    require(name) {
      if (name === '../api-config') return { notifyTemplateId: templateId }
      if (name === './data') return { call: async (action) => backendCalls.push(action) }
      throw Error('Unexpected module ' + name)
    },
  })
  const notify = exports.exports
  const grant = notify.request()
  calls.push('save task')
  const recordedGrant = notify.grant(grant).then((result) => calls.push(result ? 'grantNotify' : 'no quota'))
  assert.deepEqual(calls, ['requestSubscribeMessage', 'save task'])

  success({ [templateId]: 'accept' })
  await recordedGrant
  assert.deepEqual(calls, ['requestSubscribeMessage', 'save task', 'grantNotify'])
  assert.deepEqual(backendCalls, ['grantNotify'])
  assert.equal(await notify.grant(Promise.resolve(false)), false)
})

test('未配置服务通知时安全关闭，不阻止后端创建应用', async () => {
  const disabled = createNotifyService({ pool: {}, appId: 'id', appSecret: 'secret' })
  assert.deepEqual(await disabled.grant('user'), { enabled: false })
  disabled.start()
  disabled.stop()

  const app = createApp({ local: true, sessionSecret: 'notify-smoke', store: {} })
  const server = app.listen(0, '127.0.0.1')
  try {
    await new Promise((resolve) => server.once('listening', resolve))
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/healthz')
    assert.equal(response.status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('订阅消息符合当前微信模板字段和时间格式', async () => {
  let now = new Date('2025-06-23T00:00:00.000Z').getTime()
  let tick
  const sql = []
  const bodies = []
  const pool = {
    async query(query, values) {
      sql.push(query)
      if (query.includes('GROUP BY plan.id, plan.title'))
        return { rows: [{ id: 'plan-1', title: '湖边露营', total: 2, members: ['user-1'] }] }
      if (query.includes('WHERE task.task_day = $1::date AND NOT task.is_done AND task.task_time <>'))
        return { rows: [{ id: 'task-1', title: '确认营地', task_time: '09:30', plan_id: 'plan-1', plan_title: '湖边露营', members: ['user-1'] }] }
      if (query.includes('SELECT id, openid FROM xl_users'))
        return { rows: [{ id: 'user-1', openid: 'openid-1' }] }
      if (query.includes('INSERT INTO xl_notify_log')) return { rowCount: 1 }
      if (query.includes('UPDATE xl_notify_quota SET count = count - 1')) return { rowCount: 1 }
      if (query.includes('UPDATE xl_notify_log')) return { rowCount: 1 }
      throw Error('Unexpected SQL query')
    },
  }
  const notify = createNotifyService({
    pool,
    appId: 'app-id',
    appSecret: 'app-secret',
    templateId,
    now: () => now,
    setIntervalImpl(callback) {
      tick = callback
      return 1
    },
    clearIntervalImpl() {},
    async fetchImpl(url, options) {
      if (String(url).includes('/cgi-bin/token'))
        return { json: async () => ({ access_token: 'token-1' }) }
      bodies.push(JSON.parse(options.body))
      return { json: async () => ({ errcode: 0 }) }
    },
  })
  notify.start()
  // 多轮 setImmediate 确保整条异步发送链全部落定，避免偶发漏计发送条数
  const flush = async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  tick()
  await flush()
  now += 30 * 60 * 1000
  tick()
  await flush()
  notify.stop()

  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].template_id, templateId)
  assert.equal(bodies[0].page, 'pages/plan/index?id=plan-1')
  assert.equal(bodies[0].miniprogram_state, 'formal')
  assert.deepEqual(bodies[0].data, {
    thing1: { value: '湖边露营' },
    time6: { value: '2025年6月23日 08:00' },
    thing5: { value: '6月23日 · 共2项' },
  })
  assert.equal(bodies[1].page, 'pages/plan/index?id=plan-1')
  assert.deepEqual(bodies[1].data, {
    thing1: { value: '确认营地' },
    time6: { value: '2025年6月23日 09:30' },
    thing5: { value: '即将开始 · 湖边露营' },
  })
})
