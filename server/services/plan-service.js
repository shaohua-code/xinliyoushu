'use strict'
const crypto = require('crypto')
const digest = (s) => crypto.createHash('sha256').update(s).digest('hex')
const id = () => crypto.randomBytes(14).toString('hex')
class Notice extends Error {}
const must = (v, m = '请检查输入内容') => {
  if (!v) throw new Notice(m)
}
function str(v, max, empty = false) {
  must(typeof v === 'string' && v.trim().length <= max && (empty || v.trim().length > 0))
  return v.trim()
}
function date(v) {
  must(
    typeof v === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    '日期无效',
  )
  return v
}
const kinds = ['trip', 'camp', 'home', 'school', 'party', 'other']
function fields(s, prior) {
  must(
    s &&
      Array.isArray(s.steps) &&
      s.steps.length <= 50 &&
      typeof s.time === 'string' &&
      /^$|^([01]\d|2[0-3]):[0-5]\d$/.test(s.time),
  )
  const steps = s.steps.map((x) => {
    const text = str(x, 280)
    return { text, done: !!(prior && (prior.done || prior.steps.some((o) => o.text === text && o.done))) }
  })
  return {
    title: str(s.title, 100),
    day: date(s.day),
    time: s.time,
    note: str(s.note || '', 1200, true),
    steps,
  }
}
function task(s, uid, privatePlan = false) {
  return {
    ...fields(s),
    id: id(),
    done: false,
    owner: s.open === true && !privatePlan ? -1 : uid,
    request: null,
  }
}
function assignTask(plan, task, owner) {
  must(!plan.private, '个人待办只能由自己完成')
  must(owner === -1 || plan.members.includes(owner), '请选择已加入计划的成员')
  if (owner !== task.owner) {
    task.owner = owner
    task.request = null
  }
}
function profile(doc, uid) {
  return { id: uid, name: doc ? doc.name : '微信用户', hasProfile: !!doc, avatar: doc?.avatar || '' }
}
function project(p, uid, now) {
  const { invites, _id, createdAt, ...rest } = p
  return {
    ...rest,
    id: _id,
    invites:
      uid === p.owner
        ? invites.filter((i) => i.until > now).map(({ id, until, by }) => ({ id, until, by }))
        : [],
  }
}
const expired = '邀请已撤回、失效或已被使用，请联系发起人重新邀请'
const deny = '你暂无此操作权限'
const stale = '计划已有更新，请刷新后再试'
async function execute(store, uid, e, now = Date.now()) {
  must(uid, '请从微信内打开')
  const { action, planId, taskId } = e
  if (action === 'snapshot') {
    const plans = (await store.list(uid))
      .filter((p) => p.members.includes(uid))
      .map((p) => project(p, uid, now))
    const ids = [
      ...new Set([
        uid,
        ...plans.flatMap((p) => p.members.concat(p.invites.map((x) => x.by).filter(Boolean))),
      ]),
    ]
    const users = await store.users(ids)
    return {
      me: uid,
      users: ids.map((u) =>
        profile(
          users.find((x) => x._id === u),
          u,
        ),
      ),
      plans,
    }
  }
  if (action === 'profile') {
    const name = str(e.name, 40)
    must(Array.from(name).length <= 20, '请输入 1 至 20 个字的昵称')
    must(!/[\u0000-\u001f]/.test(name), '请重新填写昵称')
    let avatar = (await store.user(uid))?.avatar || ''
    if (e.avatarData === null) avatar = ''
    else if (e.avatarData !== undefined) {
      const s = str(e.avatarData, 81920)
      const data = Buffer.from(s, 'base64')
      must(data.length >= 32 && data.toString('base64') === s, '请重新选择头像')
      const mime =
        data.slice(0, 3).toString('hex') === 'ffd8ff'
          ? 'jpeg'
          : data.slice(0, 8).toString('hex') === '89504e470d0a1a0a'
            ? 'png'
            : ''
      must(mime, '请使用 JPG 或 PNG 图片')
      avatar = 'data:image/' + mime + ';base64,' + s
    }
    await store.setUser(uid, { name, avatar, updatedAt: now })
    return {}
  }
  if (action === 'removePartner') {
    // 伙伴是跨计划聚合出的视图：发起人从自己创建且含该伙伴的计划中一并移除
    must(typeof e.userId === 'string' && e.userId.length >= 6 && e.userId.length <= 64, '请选择要移除的伙伴')
    const mine = (await store.list(uid)).filter((p) => p.owner === uid && p.members.includes(e.userId))
    let removed = 0
    for (const p of mine) {
      const prev = p.rev
      p.members = p.members.filter((m) => m !== e.userId)
      // 伙伴名下未完成的待办退回待认领，进行中的转接请求作废
      for (const t of p.tasks) {
        if (t.owner === e.userId && !t.done) {
          t.owner = -1
          t.request = null
        }
      }
      p.rev = prev + 1
      p.updatedAt = now
      if (await store.replace(p, prev)) removed++
    }
    return { removed }
  }
  if (action === 'create' || (action === 'addTask' && !planId)) {
    const personal = action === 'addTask'
    const conversationId = !personal && typeof e.conversationId === 'string' &&
      /^[a-z0-9]{8,40}$/.test(e.conversationId) ? e.conversationId : ''
    const pid = personal ? digest('personal:' + uid).slice(0, 28)
      : conversationId ? digest('draft:' + uid + ':' + conversationId).slice(0, 28) : id()
    if (conversationId && await store.plan(pid)) return { planId: pid }
    if (personal) {
      const prior = await store.plan(pid)
      if (prior) return execute(store, uid, { ...e, planId: pid, rev: prior.rev }, now)
    }
    const s = personal ? { title: '个人待办', kind: 'other', day: e.task?.day, tasks: [e.task] } : e.plan
    must(s && kinds.includes(s.kind) && Array.isArray(s.tasks) && s.tasks.length <= 60)
    must(s.tasks.every((item) => item?.owner === undefined || item.owner === uid || (!personal && item.owner === -1)),
      '请在伙伴加入计划后分配待办')
    const p = {
      title: str(s.title, 60),
      kind: s.kind,
      day: date(s.day),
      note: str(s.note || '', 1600, true),
      private: personal,
      owner: uid,
      members: [uid],
      tasks: s.tasks.map((x) => task(x?.owner === undefined ? x : { ...x, open: x.owner === -1 }, uid, personal)),
      invites: [],
      rev: 1,
      updatedAt: now,
    }
    must(Buffer.byteLength(JSON.stringify(p)) < 240000, '请减少内容后再试')
    await store.add(pid, p, conversationId)
    return { planId: pid }
  }
  must(typeof planId === 'string' && /^[a-f0-9]{28}$/.test(planId), '计划不存在')
  const p = await store.plan(planId)
  must(p, '计划不存在或已失效')
  const host = uid === p.owner,
    member = p.members.includes(uid)
  const prev = p.rev
  p.invites = p.invites.filter((i) => i.until > now)
  const result = { planId }
  if (action === 'deletePlan') {
    // 发起人删除整个计划，普通成员仅退出；非发起人路径复用底部的 rev 乐观锁保存
    must(member, deny)
    must(e.rev === prev, stale)
    if (host) {
      await store.remove(planId)
      return result
    }
    p.members = p.members.filter((m) => m !== uid)
  } else if (action === 'preview' || action === 'apply' || action === 'withdraw') {
    must(!p.private, deny)
    if (member) return { planId, member: true }
    must(typeof e.code === 'string' && /^[0-9a-f]{48}$/.test(e.code), expired)
    const ticket = p.invites.find((i) => i.hash === digest(e.code))
    must(ticket && (!ticket.by || ticket.by === uid), expired)
    if (action === 'preview') {
      const owner = await store.user(p.owner)
      return {
        planId,
        title: p.title,
        day: p.day,
        kind: p.kind,
        owner: owner?.name || '微信用户',
        waiting: !!ticket.by,
        until: ticket.until,
      }
    }
    if (action === 'withdraw') {
      must(ticket.by === uid, deny)
      p.invites = p.invites.filter((i) => i.id !== ticket.id)
    } else {
      must(await store.user(uid), '请先填写昵称')
      if (ticket.by === uid) return { planId, waiting: true }
      must(!p.invites.some((i) => i.by === uid), '已申请加入，请等待发起人确认')
      ticket.by = uid
      result.waiting = true
    }
  } else {
    must(member, deny)
    must(e.rev === prev, stale)
    if (action === 'invite' || action === 'revoke' || action === 'review' || action === 'addPartner') {
      must(host && !p.private, deny)
      if (action === 'addPartner') {
        // 发起人直接添加合作过的伙伴，跳过邀请卡与申请流程
        must(typeof e.userId === 'string' && e.userId.length >= 6 && e.userId.length <= 64, '请选择要添加的伙伴')
        must(e.userId !== uid, '你已在计划中')
        must(await store.user(e.userId), '对方还没有填写过资料')
        if (!p.members.includes(e.userId)) p.members.push(e.userId)
      } else if (action === 'invite') {
        must(await store.user(uid), '请先填写昵称')
        must(p.invites.length < 20, '请先撤回不用的邀请')
        const code = crypto.randomBytes(24).toString('hex')
        const ticket = { id: id(), hash: digest(code), until: now + 24 * 3600000, by: '' }
        p.invites.push(ticket)
        Object.assign(result, { code, inviteId: ticket.id, until: ticket.until })
      } else {
        const ticket = p.invites.find((i) => i.id === e.inviteId)
        must(ticket, expired)
        if (action === 'review') {
          must(ticket.by && typeof e.ok === 'boolean')
          if (e.ok && !p.members.includes(ticket.by)) p.members.push(ticket.by)
        }
        p.invites = p.invites.filter((i) => i.id !== e.inviteId)
      }
    } else if (action === 'date') {
      must(host, deny)
      p.day = date(e.day)
    } else if (action === 'addTask') {
      must(p.tasks.length < 180, '清单已满，请另建一个计划')
      const added = task(e.task, uid, p.private)
      if (e.task.owner !== undefined) {
        must(host || e.task.owner === uid || e.task.owner === -1, deny)
        assignTask(p, added, e.task.owner)
      }
      p.tasks.push(added)
    } else {
      const t = p.tasks.find((x) => x.id === taskId)
      must(t, '找不到这项待办')
      if (action === 'claim') {
        must(t.owner === -1 && !t.request && !t.done, '该待办已有人负责或已完成')
        t.owner = uid
      } else if (action === 'replyTransfer') {
        must(t.request?.to === uid && typeof e.ok === 'boolean', deny)
        if (e.ok) t.owner = uid
        t.request = null
      } else {
        must(host || uid === t.owner, deny)
        switch (action) {
          case 'editTask':
            Object.assign(t, fields(e.task, t))
            if (e.task.owner !== undefined && e.task.owner !== t.owner) {
              must(host, deny)
              assignTask(p, t, e.task.owner)
              // 负责人变更：保存成功后由路由层立即给新负责人推送服务通知（待认领 -1 不通知）
              if (t.owner !== -1)
                result.assigned = { taskId: t.id, userId: t.owner, title: t.title, day: t.day, time: t.time, planTitle: p.title }
            }
            break
          case 'removeTask':
            p.tasks = p.tasks.filter((x) => x.id !== taskId)
            break
          case 'toggle':
            if (!t.done) t.progress = t.steps.map((s) => s.done)
            t.done = !t.done
            t.steps.forEach((s, i) => {
              s.done = t.done || !!t.progress?.[i]
            })
            t.request = null
            break
          case 'step':
            must(!t.done && Number.isInteger(e.index) && t.steps[e.index] && typeof e.checked === 'boolean')
            t.steps[e.index].done = e.checked
            break
          case 'transfer':
            must(
              !p.private &&
                !t.done &&
                !t.request &&
                e.to !== uid &&
                e.to !== t.owner &&
                p.members.includes(e.to),
              '请选择可接手的计划成员',
            )
            t.request = { to: e.to, from: uid }
            break
          case 'cancelTransfer':
            must(t.request)
            t.request = null
            break
          default:
            throw new Notice('操作无效')
        }
      }
    }
  }
  p.rev = prev + 1
  p.updatedAt = now
  must(Buffer.byteLength(JSON.stringify(p)) < 240000, '请减少计划内容')
  must(await store.replace(p, prev), stale)
  return result
}
module.exports = { execute, Notice, digest, date, kinds, fields }
