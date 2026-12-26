'use strict'

// One statement keeps the revision and its child rows in the same PostgreSQL snapshot.
const selectPlans = `
  SELECT plan.*, TO_CHAR(plan.plan_day, 'YYYY-MM-DD') AS day,
         ARRAY(SELECT member.user_id FROM xl_plan_members AS member
               WHERE member.plan_id = plan.id ORDER BY member.position) AS members,
         (SELECT jsonb_agg(task ORDER BY task.position) FROM xl_tasks AS task
          WHERE task.plan_id = plan.id) AS tasks,
         (SELECT jsonb_agg(invite ORDER BY invite.position) FROM xl_plan_invites AS invite
          WHERE invite.plan_id = plan.id) AS invites
  FROM xl_plans AS plan
`

function readPlan(row) {
  if (!row) return undefined
  return {
    _id: row.id,
    title: row.title,
    kind: row.kind,
    day: row.day,
    note: row.note,
    private: row.is_private,
    owner: row.owner_id,
    members: row.members,
    tasks: (row.tasks || []).map((row) => ({
      id: row.id,
      title: row.title,
      day: row.task_day,
      time: row.task_time,
      note: row.note,
      done: row.is_done,
      owner: row.owner_id === '-1' ? -1 : row.owner_id,
      steps: row.steps,
      ...(row.progress === null ? {} : { progress: row.progress }),
      request: row.transfer_request,
    })),
    invites: (row.invites || []).map((row) => ({
      id: row.id,
      hash: row.token_hash,
      until: Number(row.expires_at),
      by: row.applicant_id,
    })),
    rev: row.rev,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

async function insertAggregate(queryable, id, plan) {
  const createdAt = plan.createdAt || plan.updatedAt
  await queryable.query(
    `INSERT INTO xl_plans (id, owner_id, title, kind, plan_day, note, is_private, rev, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10)`,
    [id, plan.owner, plan.title, plan.kind, plan.day, plan.note, plan.private, plan.rev, createdAt, plan.updatedAt],
  )
  await insertChildren(queryable, id, plan)
}

async function transaction(pool, operation) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await operation(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

function createStore(pool) {
  return {
    async user(id) {
      const result = await pool.query('SELECT id, name, avatar, updated_at FROM xl_users WHERE id = $1', [id])
      const row = result.rows[0]
      return row && { _id: row.id, name: row.name, avatar: row.avatar, updatedAt: Number(row.updated_at) }
    },

    async users(ids) {
      if (!ids.length) return []
      const result = await pool.query('SELECT id, name, avatar, updated_at FROM xl_users WHERE id = ANY($1::text[])', [ids])
      return result.rows.map((row) => ({
        _id: row.id,
        name: row.name,
        avatar: row.avatar,
        updatedAt: Number(row.updated_at),
      }))
    },

    async setUser(id, data) {
      await pool.query(
        `INSERT INTO xl_users (id, name, avatar, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name, avatar = EXCLUDED.avatar, updated_at = EXCLUDED.updated_at`,
        [id, data.name, data.avatar || '', data.updatedAt],
      )
    },

    // 登录时保存 openid，供订阅消息（到期提醒）发送使用；用户资料行可能尚未建立
    async saveOpenid(id, openid) {
      const updated = await pool.query('UPDATE xl_users SET openid = $2 WHERE id = $1', [id, openid])
      if (updated.rowCount) return
      await pool.query(
        `INSERT INTO xl_users (id, name, avatar, updated_at, openid) VALUES ($1, '', '', $2, $3)`,
        [id, Date.now(), openid],
      )
    },

    async plan(id) {
      const result = await pool.query(selectPlans + ' WHERE plan.id = $1', [id])
      return readPlan(result.rows[0])
    },

    async list(userId) {
      const result = await pool.query(
        selectPlans + `WHERE EXISTS (
           SELECT 1 FROM xl_plan_members AS member
           WHERE member.plan_id = plan.id AND member.user_id = $1
         )
         ORDER BY plan.updated_at DESC, plan.id DESC`,
        [userId],
      )
      return result.rows.map(readPlan)
    },

    async add(id, plan, conversationId) {
      await transaction(pool, async (client) => {
        if (conversationId) {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ai:' + plan.owner])
          const prior = await client.query('SELECT 1 FROM xl_plans WHERE id=$1', [id])
          if (prior.rowCount) return
          await client.query('DELETE FROM xl_ai_conversations WHERE user_id=$1 AND id=$2', [plan.owner, conversationId])
        }
        await insertAggregate(client, id, plan)
      })
    },

    async replace(plan, revision) {
      return transaction(pool, async (client) => {
        const updated = await client.query(
          `UPDATE xl_plans
           SET owner_id = $2, title = $3, kind = $4, plan_day = $5::date,
               note = $6, is_private = $7, rev = $8, updated_at = $9
           WHERE id = $1 AND rev = $10`,
          [
            plan._id,
            plan.owner,
            plan.title,
            plan.kind,
            plan.day,
            plan.note,
            plan.private,
            plan.rev,
            plan.updatedAt,
            revision,
          ],
        )
        if (updated.rowCount !== 1) return false
        const previousMembers = await client.query(
          'DELETE FROM xl_plan_members WHERE plan_id = $1 RETURNING user_id, joined_at',
          [plan._id],
        )
        await client.query('DELETE FROM xl_tasks WHERE plan_id = $1', [plan._id])
        await client.query('DELETE FROM xl_plan_invites WHERE plan_id = $1', [plan._id])
        const joinedAt = new Map(previousMembers.rows.map((row) => [row.user_id, row.joined_at]))
        await insertChildren(client, plan._id, plan, joinedAt)
        return true
      })
    },

    // 删除整个计划：成员、待办、邀请三张子表依赖外键级联清理
    async remove(id) {
      const result = await pool.query('DELETE FROM xl_plans WHERE id = $1', [id])
      return result.rowCount === 1
    },
  }
}

async function insertChildren(queryable, id, plan, joinedAt = new Map()) {
  const members = plan.members.map((userId, index) => ({
    user_id: userId,
    position: index + 1,
    joined_at: joinedAt.get(userId) ?? plan.updatedAt,
  }))
  await queryable.query(
    `INSERT INTO xl_plan_members (plan_id, user_id, position, joined_at)
     SELECT $1, item.user_id, item.position, item.joined_at
     FROM jsonb_to_recordset($2::jsonb) AS item(user_id text, position integer, joined_at bigint)`,
    [id, JSON.stringify(members)],
  )
  await queryable.query(
    `INSERT INTO xl_tasks
       (id, plan_id, position, title, task_day, task_time, note, is_done, owner_id, steps, progress, transfer_request)
     SELECT item.id, $1, item.position, item.title, item.day::date, item.time, item.note,
            item.done, item.owner, item.steps, item.progress, item.request
     FROM jsonb_to_recordset($2::jsonb) AS item(
       id text, position integer, title text, day text, time text, note text,
       done boolean, owner text, steps jsonb, progress jsonb, request jsonb
     )`,
    [
      id,
      JSON.stringify(
        plan.tasks.map((task, index) => ({
          id: task.id,
          position: index + 1,
          title: task.title,
          day: task.day,
          time: task.time,
          note: task.note,
          done: task.done,
          owner: String(task.owner),
          steps: task.steps,
          progress: task.progress ?? null,
          request: task.request,
        })),
      ),
    ],
  )
  await queryable.query(
    `INSERT INTO xl_plan_invites (id, plan_id, position, token_hash, expires_at, applicant_id)
     SELECT item.id, $1, item.position, item.hash, item.until, item.applicant
     FROM jsonb_to_recordset($2::jsonb) AS item(
       id text, position integer, hash text, until bigint, applicant text
     )`,
    [
      id,
      JSON.stringify(
        plan.invites.map((invite, index) => ({
          id: invite.id,
          position: index + 1,
          hash: invite.hash,
          until: invite.until,
          applicant: invite.by || '',
        })),
      ),
    ],
  )
}

module.exports = { createStore, insertAggregate, transaction }
