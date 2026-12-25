'use strict'

const { randomUUID } = require('node:crypto')
const { transaction } = require('./store')
const { ModelError } = require('../ai/model-client')

// 数据库中的 running 行就是队列。短期租约允许服务重启后重新处理未完成的一轮。
function createPersistentConversations(pool, { prepare, run, snapshot, readId }) {
  const active = new Map()
  const key = (user, id) => user + ':' + id
  let draining = false
  let timer
  const failure = (error) => console.warn('AI background job', error.code || error.name)

  async function work({ user_id: user, id, state, lease_id: lease }) {
    const job = key(user, id)
    active.set(job, state)
    let dirty = false
    let writing = Promise.resolve()
    let heartbeat = Date.now()
    // 中间结果合并写入；进度写入和最终结果按顺序提交，旧工作进程不能覆盖新租约。
    const flush = setInterval(() => {
      if (!dirty && Date.now() - heartbeat < 10000) return
      dirty = false
      heartbeat = Date.now()
      const value = JSON.stringify(state)
      writing = writing.then(() => pool.query(
        `UPDATE xl_ai_conversations SET state=$4, lease_until=NOW()+INTERVAL '40 seconds'
          WHERE user_id=$1 AND id=$2 AND lease_id=$3`,
        [user, id, lease, value],
      )).catch(failure)
    }, 1000)
    try {
      if (state.turn.attempts > 1) {
        state.events.push({ type: 'model', title: '正在恢复上次中断的生成', at: Date.now() })
        delete state.turn.result.preview
      }
      if (state.turn.attempts > 3) {
        state.turn.result = { status: 'failed', message: '生成多次中断，已保留回答，请重试这一步' }
      } else {
        await run(state, () => { dirty = true })
      }
      clearInterval(flush)
      await writing
      await pool.query(
        `UPDATE xl_ai_conversations SET state=$4, running=false, lease_id=NULL, lease_until=NULL, updated_at=NOW()
          WHERE user_id=$1 AND id=$2 AND lease_id=$3`,
        [user, id, lease, state],
      )
    } finally {
      clearInterval(flush)
      if (active.get(job) === state) active.delete(job)
    }
  }

  async function drain() {
    if (draining) return
    draining = true
    try {
      while (active.size < 4) {
        const result = await pool.query(
          `WITH next AS (
             SELECT user_id, id FROM xl_ai_conversations
             WHERE running AND (lease_until IS NULL OR lease_until < NOW())
             ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED
           )
           UPDATE xl_ai_conversations AS c
           SET lease_id=$1, lease_until=NOW()+INTERVAL '40 seconds',
               state=jsonb_set(state, '{turn,attempts}', to_jsonb(COALESCE((state#>>'{turn,attempts}')::int,0)+1))
           FROM next WHERE c.user_id=next.user_id AND c.id=next.id RETURNING c.*`, [randomUUID()],
        )
        if (!result.rowCount) break
        void work(result.rows[0]).catch(failure)
      }
    } catch (error) {
      failure(error)
    } finally {
      draining = false
    }
  }

  function submit(kind) {
    return async (user, input) => {
      const id = readId(input.conversationId)
      const state = await transaction(pool, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ai:' + user])
        const existing = await client.query(
          'SELECT state FROM xl_ai_conversations WHERE user_id=$1 AND id=$2 FOR UPDATE', [user, id],
        )
        const prior = existing.rows[0]?.state
        const next = prepare(prior, input, kind)
        if (next === prior) return prior
        const busy = await client.query('SELECT 1 FROM xl_ai_conversations WHERE user_id=$1 AND running', [user])
        if (busy.rowCount) throw new ModelError('AI 正在处理你的另一条消息，请稍后重试', 429)
        await client.query(
          `INSERT INTO xl_ai_conversations (user_id,id,state,running) VALUES ($1,$2,$3,true)
           ON CONFLICT (user_id,id) DO UPDATE SET state=EXCLUDED.state, running=true,
             lease_id=NULL, lease_until=NULL, updated_at=NOW()`, [user, id, next],
        )
        return next
      })
      void drain()
      return snapshot(state)
    }
  }

  return {
    start: submit('start'), reply: submit('answer'), retry: submit('retry'), revise: submit('revise'),
    startWorker() {
      if (timer) return
      timer = setInterval(drain, 5000)
      timer.unref()
      void drain()
    },
    stopWorker() { clearInterval(timer) },
    async get(user, input) {
      const id = readId(input.conversationId)
      const running = active.get(key(user, id))
      if (running?.turn.result.status === 'running') return snapshot(running)
      const { rows } = await pool.query('SELECT state FROM xl_ai_conversations WHERE user_id=$1 AND id=$2', [user, id])
      if (!rows.length) throw new ModelError('对话已移除，请重新开始', 410)
      return snapshot(rows[0].state)
    },
    async list(user) {
      const { rows } = await pool.query(
        `SELECT id, state#>>'{messages,0,content}' AS text, state#>>'{turn,id}' AS "turnId",
                state#>>'{turn,result,status}' AS status
         FROM xl_ai_conversations WHERE user_id=$1 ORDER BY updated_at DESC`, [user],
      )
      return rows
    },
    async drop(user, input) {
      const id = readId(input.conversationId)
      await pool.query('DELETE FROM xl_ai_conversations WHERE user_id=$1 AND id=$2', [user, id])
      active.delete(key(user, id))
      return {}
    },
  }
}

module.exports = { createPersistentConversations }
