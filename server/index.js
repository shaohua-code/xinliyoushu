'use strict'

const { Pool } = require('pg')
const { createApp } = require('./app')
const { createStore } = require('./db/store')
const { createConversationService } = require('./ai/conversation')

const local = process.env.XINLI_LOCAL_MODE === '1'
const lanHost = local ? '' : process.env.XINLI_LAN_HOST
const host = local ? '127.0.0.1' : lanHost
const port = Number(process.env.PORT || 3000)
if (!local && !process.env.SESSION_SECRET)
  throw new Error('生产环境必须设置 SESSION_SECRET，确保登录状态可以安全续用')

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const conversation = createConversationService(process.env, fetch, pool)
const app = createApp({
  conversation,
  store: createStore(pool),
  appId: process.env.WECHAT_APPID || '',
  appSecret: process.env.WECHAT_APP_SECRET || '',
  sessionSecret: process.env.SESSION_SECRET,
  local,
})
const server = app.listen(port, host)
server.on('listening', () => {
  conversation.startWorker()
  console.log(host ? '后端 http://' + host + ':' + port : 'xinli backend listening on ' + port)
})
server.on('error', (error) => {
  console.error('无法启动后端', error.message)
  process.exitCode = 1
})

function shutdown() {
  conversation.stopWorker()
  server.close(async () => {
    await pool.end()
    process.exitCode = 0
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

module.exports = { app, pool, server }
