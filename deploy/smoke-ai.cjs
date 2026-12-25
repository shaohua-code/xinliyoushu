'use strict'

// Run inside the application container via stdin. No real user identity is used.
const { randomBytes } = require('node:crypto')
const { createSession } = require('/app/server/auth/session')
const { Pool } = require('pg')
const user = randomBytes(16).toString('hex')
const conversationId = 'smoke' + randomBytes(12).toString('hex')
const token = createSession(process.env.SESSION_SECRET).issue(user)
const started = Date.now()
let submitted = false

async function request(action, params = {}) {
  const response = await fetch('http://127.0.0.1:3000/api/data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action, ...params }),
    signal: AbortSignal.timeout(15000),
  })
  const body = await response.json()
  if (!response.ok || !body.ok) throw Error(action + ' failed with HTTP ' + response.status)
  return body.data
}

async function main() {
  try {
    const snapshot = await request('snapshot')
    if (snapshot.plans.length !== 0) throw Error('Temporary test account was not isolated')
    let result = await request('aiStart', {
      conversationId,
      turnId: 'turn' + randomBytes(12).toString('hex'),
      today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()),
      text: '今天晚上20点在家整理书桌，只需要一个人，预算0元，约30分钟。安排三个简单步骤，没有其他要求，请直接整理成计划草稿。',
    })
    submitted = true
    while (result.status === 'running' && Date.now() - started < 240000) {
      await new Promise(resolve => setTimeout(resolve, 3000))
      result = await request('aiStatus', { conversationId })
    }
    if (!['form', 'completed'].includes(result.status)) throw Error('AI did not return a usable result')
    console.log(JSON.stringify({
      ok: true,
      test: 'authenticated-snapshot-persistent-ai-status',
      status: result.status,
      taskCount: result.draft?.tasks?.length || 0,
      elapsedMs: Date.now() - started,
    }))
  } finally {
    if (submitted) await request('aiDrop', { conversationId })
    const pool = new Pool({ connectionString: process.env.DATABASE_URL })
    try {
      const result = await pool.query('SELECT 1 FROM xl_ai_conversations WHERE user_id=$1', [user])
      if (result.rowCount) throw Error('Temporary smoke-test conversation was not removed')
      console.log('Temporary test conversation removed. No plan was published.')
    } finally {
      await pool.end()
    }
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
