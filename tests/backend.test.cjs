'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { execute, Notice, digest } = require('../server/services/plan-service')

const [a, b, c] = ['晴晴', '小海', '大方'].map((name) => digest('local:' + name).slice(0, 32))
const start = Date.UTC(2027, 1, 1)
const day = '2027-02-15'
const openTask = {
  title: '去取蛋糕',
  day,
  time: '15:45',
  steps: ['查看订单', '核对祝福语'],
  note: '奶油款',
  open: true,
}
const plan = { title: '生日会', kind: 'party', day, note: '保密惊喜', tasks: [openTask] }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function fixture() {
  const people = new Map(),
    plans = new Map()
  // Detached reads model database snapshots so failed writes cannot mutate the stored document.
  const store = {
    user: async (uid) => structuredClone(people.get(uid)),
    users: async (ids) => structuredClone(ids.map((id) => people.get(id)).filter(Boolean)),
    setUser: async (_id, data) => people.set(_id, structuredClone({ _id, ...data })),
    plan: async (id) => structuredClone(plans.get(id)),
    list: async (uid) => structuredClone([...plans.values()].filter((p) => p.members.includes(uid))),
    add: async (_id, data) => {
      assert(!plans.has(_id))
      plans.set(_id, structuredClone({ _id, ...data }))
    },
    replace: async (p, rev) => {
      if (plans.get(p._id)?.rev !== rev) return false
      plans.set(p._id, structuredClone(p))
      return true
    },
  }
  const run = (uid, action, data = {}, now = start) => execute(store, uid, { action, ...data }, now)
  const snapshot = (uid) => run(uid, 'snapshot')
  const get = (planId) => store.plan(planId)
  const write = async (uid, action, planId, data = {}, now = start) =>
    run(uid, action, { planId, rev: (await get(planId)).rev, ...data }, now)
  const ready = async () => {
    for (const [id, name] of [
      [a, '晴晴'],
      [b, '小海'],
      [c, '大方'],
    ])
      await run(id, 'profile', { name })
    return (await run(a, 'create', { plan })).planId
  }
  const join = async (planId, id) => {
    const { inviteId, code } = await write(a, 'invite', planId)
    await run(id, 'apply', { planId, code })
    await write(a, 'review', planId, { inviteId, ok: true })
  }
  return { run, snapshot, get, write, ready, join }
}
const denied = (promise, pattern) =>
  assert.rejects(promise, (e) => e instanceof Notice && pattern.test(e.message))

test('新用户可填昵称、更新和移除头像，独立账号不能查看其他用户资料', async () => {
  const { run, snapshot } = fixture()
  assert.equal((await snapshot(a)).users[0].hasProfile, false)
  await run(a, 'profile', { name: ' 晴晴 ', avatarData: png })
  await run(a, 'profile', { name: '晴天' })
  assert.deepEqual((await snapshot(a)).users, [
    { id: a, name: '晴天', avatar: 'data:image/png;base64,' + png, hasProfile: true },
  ])
  assert.deepEqual(
    (await snapshot(b)).users.map((x) => x.id),
    [b],
  )
  await run(a, 'profile', { name: '晴天', avatarData: null })
  assert.equal((await snapshot(a)).users[0].avatar, '')
  await denied(run(a, 'profile', { name: '  ' }), /输入/)
  await denied(run(a, 'profile', { name: '晴天', avatarData: 'abcd' }), /头像/)
})

test('个人待办按账号归档，不能转发邀请，另一位用户看不到任务', async () => {
  const { run, write, snapshot, get } = fixture()
  const { planId } = await run(a, 'addTask', { task: openTask })
  await run(a, 'addTask', { task: { ...openTask, title: '鲜花' } })
  const p = await get(planId)
  assert.equal(p.private, true)
  assert.deepEqual(
    p.tasks.map((t) => t.owner),
    [a, a],
  )
  assert.equal((await snapshot(a)).plans.length, 1)
  assert.deepEqual((await snapshot(b)).plans, [])
  await denied(write(a, 'invite', planId), /权限/)
  await denied(write(b, 'addTask', planId, { task: openTask }), /权限/)
})

test('邀请预览仅含摘要，加入前的待办、备注和成员列表保持私有', async () => {
  const { ready, run, write, get, snapshot } = fixture(),
    planId = await ready()
  const { code, until } = await write(a, 'invite', planId)
  const preview = await run(b, 'preview', { planId, code })
  assert.deepEqual(preview, {
    planId,
    title: plan.title,
    day,
    kind: 'party',
    owner: '晴晴',
    waiting: false,
    until,
  })
  assert.equal((await get(planId)).invites[0].hash, digest(code))
  assert(!JSON.stringify(await get(planId)).includes(code))
  await run(b, 'apply', { planId, code })
  assert.equal((await run(b, 'preview', { planId, code })).waiting, true)
  assert.deepEqual((await snapshot(b)).plans, [])
  await denied(write(b, 'date', planId, { day }), /权限/)
  const host = await snapshot(a)
  assert.equal(host.plans[0].invites[0].by, b)
  assert.deepEqual(
    host.users.map((u) => u.name),
    ['晴晴', '小海'],
  )
  assert(!JSON.stringify(host).includes(digest(code)))
})

test('重复申请幂等，另一个人无法使用已绑定邀请，批准后可见详情且无法重复批准', async () => {
  const { ready, run, write, get, snapshot } = fixture(),
    planId = await ready()
  const { code, inviteId } = await write(a, 'invite', planId)
  await run(b, 'apply', { planId, code })
  const rev = (await get(planId)).rev
  await run(b, 'apply', { planId, code })
  assert.equal((await get(planId)).rev, rev)
  await denied(run(c, 'apply', { planId, code }), /邀请/)
  await denied(write(b, 'review', planId, { inviteId, ok: true }), /权限/)
  await write(a, 'review', planId, { inviteId, ok: true })
  const p = (await snapshot(b)).plans[0]
  assert.deepEqual(p.members, [a, b])
  assert.equal(p.tasks[0].note, openTask.note)
  assert.equal(p.note, plan.note)
  assert.equal((await run(b, 'preview', { planId, code })).member, true)
  await denied(write(a, 'review', planId, { inviteId, ok: true }), /邀请/)
  await denied(run(c, 'preview', { planId, code }), /邀请/)
  await write(a, 'invite', planId)
  assert.deepEqual((await snapshot(b)).plans[0].invites, [])
  await denied(write(b, 'invite', planId), /权限/)
})

test('发起人撤回或拒绝、申请人撤回都使旧邀请无效', async () => {
  const { ready, run, write, snapshot } = fixture(),
    planId = await ready()
  for (const kind of ['revoke', 'review', 'withdraw']) {
    const { code, inviteId } = await write(a, 'invite', planId)
    await run(b, 'apply', { planId, code })
    if (kind === 'withdraw') await run(b, kind, { planId, code })
    else await write(a, kind, planId, { inviteId, ok: false })
    await denied(run(b, 'preview', { planId, code }), /邀请/)
    assert.deepEqual((await snapshot(b)).plans, [])
    assert.deepEqual(
      (await snapshot(a)).users.map((u) => u.id),
      [a],
    )
  }
})

test('邀请在 24 小时到期，过期申请不可再批准', async () => {
  const { ready, run, write } = fixture(),
    planId = await ready()
  const { code, until, inviteId } = await write(a, 'invite', planId)
  assert.equal(until, start + 86400000)
  await run(b, 'apply', { planId, code }, until - 1)
  await denied(run(b, 'preview', { planId, code }, until), /邀请/)
  await denied(write(a, 'review', planId, { inviteId, ok: true }, until), /邀请/)
  assert.deepEqual((await run(a, 'snapshot', {}, until)).plans[0].invites, [])
})

test('两人同时认领只有一个人成功，旧版本操作无法覆盖更新', async () => {
  const { ready, run, join, get } = fixture(),
    planId = await ready()
  await join(planId, b)
  await join(planId, c)
  const p = await get(planId),
    input = { planId, rev: p.rev, taskId: p.tasks[0].id }
  const race = await Promise.allSettled([run(b, 'claim', input), run(c, 'claim', input)])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(race.find((r) => r.status === 'rejected').reason.message, /刷新/)
  const current = await get(planId)
  assert.equal(current.rev, p.rev + 1)
  assert.equal(current.tasks[0].owner, race[0].status === 'fulfilled' ? b : c)
  await denied(run(a, 'removeTask', input), /刷新/)
  assert.deepEqual(await get(planId), current)
})

test('转办须由收件人确认，婉拒、撤回不改变原负责人，编辑及完成恢复均保留步骤', async () => {
  const { ready, write, join, get } = fixture(),
    planId = await ready()
  await join(planId, b)
  const task = async () => (await get(planId)).tasks[0]
  const taskId = (await task()).id
  const act = (uid, action, data = {}) => write(uid, action, planId, { taskId, ...data })
  await act(b, 'claim')
  await act(b, 'step', { index: 0, checked: true })
  await denied(act(b, 'transfer', { to: c }), /成员/)
  await join(planId, c)
  await act(b, 'transfer', { to: c })
  await denied(act(a, 'replyTransfer', { ok: true }), /权限/)
  await act(c, 'replyTransfer', { ok: false })
  assert.equal((await task()).owner, b)
  await act(b, 'transfer', { to: c })
  await act(b, 'cancelTransfer')
  assert.equal((await task()).request, null)
  await act(b, 'transfer', { to: c })
  assert.equal((await task()).owner, b)
  await act(c, 'replyTransfer', { ok: true })
  assert.equal((await task()).owner, c)
  assert.equal((await task()).request, null)
  await denied(act(b, 'removeTask'), /权限/)
  await act(c, 'editTask', { task: { ...openTask, title: '取货', time: '16:30' } })
  assert.deepEqual(
    (await task()).steps.map((s) => s.done),
    [true, false],
  )
  await act(c, 'toggle')
  assert((await task()).steps.every((s) => s.done))
  await act(c, 'toggle')
  assert.deepEqual(
    (await task()).steps.map((s) => s.done),
    [true, false],
  )
  await act(c, 'removeTask')
  assert.deepEqual((await get(planId)).tasks, [])
})

test('发起人可同时分配负责人和修改时分，成员只能编辑自己负责的待办', async () => {
  const { ready, write, join, get, snapshot } = fixture()
  const planId = await ready()
  await join(planId, b)
  const taskId = (await get(planId)).tasks[0].id
  const edit = (uid, owner, time) => write(uid, 'editTask', planId, {
    taskId, task: { ...openTask, owner, time },
  })
  await denied(edit(a, c, '09:37'), /成员/)
  const edited = await edit(a, b, '09:37')
  // 负责人变更保存成功后携带通知信息，由路由层立即推送给新负责人
  assert.deepEqual(edited.assigned, { taskId, userId: b, title: openTask.title, day, time: '09:37', planTitle: plan.title })
  assert.equal((await snapshot(b)).plans[0].tasks[0].time, '09:37')
  assert.equal((await get(planId)).tasks[0].owner, b)
  await write(b, 'step', planId, { taskId, index: 0, checked: true })
  await denied(edit(b, a, '20:23'), /权限/)
  await write(b, 'transfer', planId, { taskId, to: a })
  // 退回待认领不属于负责人变更，不触发通知
  const open = await edit(a, -1, '23:59')
  assert.equal(open.assigned, undefined)
  const updated = (await get(planId)).tasks[0]
  assert.equal(updated.owner, -1)
  assert.equal(updated.time, '23:59')
  assert.equal(updated.request, null)
  assert.equal(updated.steps[0].done, true)
})

test('无昵称的用户完成资料前无法邀请或提交加入申请', async () => {
  const { run, write } = fixture(),
    { planId } = await run(a, 'create', { plan })
  await denied(write(a, 'invite', planId), /昵称/)
  await run(a, 'profile', { name: '晴晴' })
  const { code } = await write(a, 'invite', planId)
  await denied(run(b, 'apply', { planId, code }), /昵称/)
  await run(b, 'profile', { name: '小海' })
  assert.equal((await run(b, 'apply', { planId, code })).waiting, true)
})

test('日期或时间无效时不会写入待办', async () => {
  const { ready, get, write } = fixture(),
    planId = await ready()
  const old = await get(planId)
  await denied(write(a, 'addTask', planId, { task: { ...openTask, day: '2027-02-29' } }), /日期/)
  await denied(write(a, 'addTask', planId, { task: { ...openTask, time: '24:01' } }), /输入/)
  assert.deepEqual(await get(planId), old)
})
