'use strict'

// 微信订阅消息（到期提醒）服务：
// 1. 前端在用户点击创建计划/添加待办/加入计划后调用 wx.requestSubscribeMessage，
//    授权成功即上报 grantNotify，为该用户增加一条可发送额度（一次性订阅：授权一次只能发一条）。
// 2. 后端进程内置定时扫描（北京时间）：
//    - 每天 08:00 给「今天到期且未完成」的待办成员发一条当日提醒（按计划聚合，一个计划一条）；
//    - 对设置了具体时刻的待办，在到期前 1 小时内再发一条单独提醒，服务中途恢复后会自动补发。
// 3. 每发送一条消耗一次额度；发送结果写入日志表去重，同一提醒绝不重复发送。

const TOKEN_TTL = 7000 * 1000 // access_token 官方有效期 7200 秒，提前留缓冲
const MORNING_HOUR = 8 // 每日提醒的北京时间整点
const HOUR_BEFORE = 60 // 到期前多少分钟触发第二条提醒
const QUOTA_LIMIT = 50 // 单用户额度上限，防止授权长期堆积

// 北京时间固定为 UTC+8：把时刻加 8 小时后按 UTC 字段读取即是北京墙上时间
function beijing(time) {
  const iso = new Date(time + 8 * 3600 * 1000).toISOString()
  const hour = Number(iso.slice(11, 13))
  const minute = Number(iso.slice(14, 16))
  return { date: iso.slice(0, 10), hour, minute, minutes: hour * 60 + minute }
}

// 订阅消息 thing 字段上限 20 个字符，超长截断
const clip = (text, max = 20) => (text.length > max ? text.slice(0, max - 1) + '…' : text)

function createNotifyService({
  pool,
  appId = '',
  appSecret = '',
  templateId = '',
  fetchImpl = fetch,
  now = Date.now,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
}) {
  // 模板、密钥或数据库未配置时返回空实现，本地联调和未开通订阅消息的环境安全降级
  if (!pool || !appId || !appSecret || !templateId) {
    return {
      grant: async () => ({ enabled: false }),
      assigned: async () => {},
      start() {},
      stop() {},
    }
  }

  const cached = { token: '', expiry: 0 }
  let timer = null
  let sweeping = false
  let lastMorning = ''

  async function accessToken() {
    if (cached.token && now() < cached.expiry) return cached.token
    const url = new URL('https://api.weixin.qq.com/cgi-bin/token')
    url.search = new URLSearchParams({ grant_type: 'client_credential', appid: appId, secret: appSecret })
    const result = await (await fetchImpl(url)).json()
    if (!result.access_token) throw new Error('获取 access_token 失败 ' + (result.errcode || '') + result.errmsg)
    cached.token = result.access_token
    cached.expiry = now() + TOKEN_TTL
    return cached.token
  }

  // 调用微信发送接口；token 过期时清缓存重试一次
  async function sendSubscribe(openid, message, refreshed = false) {
    const token = await accessToken()
    const response = await fetchImpl(
      'https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=' + encodeURIComponent(token),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          touser: openid,
          template_id: templateId,
          page: 'pages/plan/index?id=' + encodeURIComponent(message.planId),
          miniprogram_state: 'formal',
          lang: 'zh_CN',
          data: message.data,
        }),
      },
    )
    const result = await response.json()
    if (result.errcode === 0) return result
    if (!refreshed && (result.errcode === 40001 || result.errcode === 42001)) {
      cached.token = ''
      return sendSubscribe(openid, message, true)
    }
    const error = new Error('发送订阅消息失败 ' + result.errcode + ' ' + (result.errmsg || ''))
    error.code = result.errcode
    throw error
  }

  // 给一个成员发一条提醒：日志表先占位去重，再扣额度，最后调微信接口。
  // 用户拒绝（43101）说明额度无效，退还额度并记录 refused；其他错误退还额度、删掉占位行等下轮重试。
  async function deliverOne(userId, kind, targetId, dayKey, message, openids) {
    const claimed = await pool.query(
      `INSERT INTO xl_notify_log (user_id, kind, target_id, day_key, status, sent_at)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       ON CONFLICT (user_id, kind, target_id, day_key) DO UPDATE
       SET status = 'pending', sent_at = EXCLUDED.sent_at
       WHERE xl_notify_log.status IN ('noopenid', 'quota')
       RETURNING user_id`,
      [userId, kind, targetId, dayKey, now()],
    )
    if (!claimed.rowCount) return
    const openid = openids.get(userId)
    const quota = await pool.query(
      'UPDATE xl_notify_quota SET count = count - 1 WHERE user_id = $1 AND count > 0 RETURNING count',
      [userId],
    )
    if (!quota.rowCount || !openid) {
      await pool.query(
        `UPDATE xl_notify_log SET status = $2, sent_at = $3
         WHERE user_id = $1 AND kind = $4 AND target_id = $5 AND day_key = $6`,
        [userId, openid ? 'quota' : 'noopenid', now(), kind, targetId, dayKey],
      )
      return
    }
    try {
      await sendSubscribe(openid, message)
      await pool.query(
        `UPDATE xl_notify_log SET status = 'sent', sent_at = $2
         WHERE user_id = $1 AND kind = $3 AND target_id = $4 AND day_key = $5`,
        [userId, now(), kind, targetId, dayKey],
      )
    } catch (error) {
      await pool.query('UPDATE xl_notify_quota SET count = LEAST(count + 1, $2) WHERE user_id = $1', [userId, QUOTA_LIMIT])
      if (error.code === 43101) {
        // 用户拒收或额度已被平台判定无效：记录后不再重试，避免反复打扰
        await pool.query(
          `UPDATE xl_notify_log SET status = 'refused', sent_at = $3
           WHERE user_id = $1 AND kind = $4 AND target_id = $5 AND day_key = $6`,
          [userId, now(), kind, targetId, dayKey],
        )
      } else {
        await pool.query(
          'DELETE FROM xl_notify_log WHERE user_id = $1 AND kind = $4 AND target_id = $5 AND day_key = $6',
          [userId, kind, targetId, dayKey],
        )
        console.error('notify deliver failed', error.message)
      }
    }
  }

  // 批量发给计划的全体成员（含发起人），openids 为成员 -> openid 映射
  async function deliver(members, kind, targetId, dayKey, message, openids) {
    for (const userId of members) await deliverOne(userId, kind, targetId, dayKey, message, openids)
  }

  // 负责人变更后立即通知新负责人：复用一次性额度与日志链路，
  // 目标 ID 追加时间戳，同一待办反复换人也不会被日志去重拦住
  async function assigned(planId, change) {
    const openids = await loadOpenids([change.userId])
    const [year, month, day] = change.day.split('-')
    await deliverOne(
      change.userId, 'assign', change.taskId + ':' + now(), beijing(now()).date,
      {
        planId,
        data: {
          thing1: { value: clip(change.title) },
          time6: { value: year + '年' + Number(month) + '月' + Number(day) + '日' + (change.time ? ' ' + change.time : '') },
          thing5: { value: clip('新安排给你 · ' + change.planTitle) },
        },
      },
      openids,
    )
  }

  // 每天 08:00：今天到期且未完成的待办，按计划聚合成一条提醒发给每个成员
  async function sweepMorning(date) {
    const plans = await pool.query(
      `SELECT plan.id, plan.title,
              COUNT(*)::int AS total,
              ARRAY(SELECT DISTINCT member.user_id FROM xl_plan_members AS member
                    WHERE member.plan_id = plan.id) AS members
       FROM xl_tasks AS task
       JOIN xl_plans AS plan ON plan.id = task.plan_id
       WHERE task.task_day = $1::date AND NOT task.is_done
       GROUP BY plan.id, plan.title`,
      [date],
    )
    for (const plan of plans.rows) {
      const openids = await loadOpenids(plan.members)
      const [year, month, day] = date.split('-')
      await deliver(
        plan.members, 'morning', plan.id, date,
        {
          planId: plan.id,
          data: {
            // 订阅模板字段：thing1 事件名、time6 时间、thing5 备注。
            thing1: { value: clip(plan.title) },
            time6: { value: year + '年' + Number(month) + '月' + Number(day) + '日 08:00' },
            thing5: { value: clip(Number(month) + '月' + Number(day) + '日 · 共' + plan.total + '项') },
          },
        },
        openids,
      )
    }
  }

  // 到期前 1 小时：对今天设置了具体时刻且未完成的待办逐条提醒
  async function sweepHour(bj) {
    const tasks = await pool.query(
      `SELECT task.id, task.title, task.task_time, plan.id AS plan_id, plan.title AS plan_title,
              ARRAY(SELECT DISTINCT member.user_id FROM xl_plan_members AS member
                    WHERE member.plan_id = plan.id) AS members
       FROM xl_tasks AS task
       JOIN xl_plans AS plan ON plan.id = task.plan_id
       WHERE task.task_day = $1::date AND NOT task.is_done AND task.task_time <> ''`,
      [bj.date],
    )
    const [year, month, day] = bj.date.split('-')
    for (const task of tasks.rows) {
      const [hour, minute] = task.task_time.split(':').map(Number)
      if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue
      const due = hour * 60 + minute
      // 距到期不足 1 小时才提醒（含服务中断恢复后的当天补发），去重由日志表主键保证
      if (bj.minutes < due - HOUR_BEFORE) continue
      const overdue = bj.minutes >= due
      const openids = await loadOpenids(task.members)
      await deliver(
        task.members, 'hour', task.id, bj.date,
        {
          planId: task.plan_id,
          data: {
            thing1: { value: clip(task.title) },
            time6: { value: year + '年' + Number(month) + '月' + Number(day) + '日 ' + task.task_time },
            thing5: { value: clip(overdue ? '已到时间，记得完成' : '即将开始 · ' + task.plan_title) },
          },
        },
        openids,
      )
    }
  }

  async function loadOpenids(members) {
    const rows = await pool.query('SELECT id, openid FROM xl_users WHERE id = ANY($1::text[]) AND openid <> \'\'', [members])
    return new Map(rows.rows.map((row) => [row.id, row.openid]))
  }

  async function sweep() {
    if (sweeping) return
    sweeping = true
    try {
      const bj = beijing(now())
      await sweepHour(bj)
      // 早报在 08:00–08:59 窗口内触发一次；服务跨过窗口恢复时同样补跑当天
      if (bj.hour === MORNING_HOUR && lastMorning !== bj.date) {
        lastMorning = bj.date
        await sweepMorning(bj.date)
      }
    } catch (error) {
      console.error('notify sweep failed', error.message)
    } finally {
      sweeping = false
    }
  }

  return {
    // 前端订阅授权成功后上报，为用户增加一条发送额度
    async grant(userId) {
      await pool.query(
        `INSERT INTO xl_notify_quota (user_id, count, updated_at) VALUES ($1, 1, $2)
         ON CONFLICT (user_id) DO UPDATE SET count = LEAST(xl_notify_quota.count + 1, $3), updated_at = $2`,
        [userId, now(), QUOTA_LIMIT],
      )
      return { enabled: true }
    },
    // 负责人变更后立即推送一条服务通知给新负责人
    assigned,
    start() {
      if (timer) clearIntervalImpl(timer)
      timer = setIntervalImpl(() => void sweep(), 30 * 1000)
      timer.unref?.()
    },
    stop() {
      if (timer) {
        clearIntervalImpl(timer)
        timer = null
      }
    },
  }
}

module.exports = { createNotifyService, beijing }
