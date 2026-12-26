'use strict'

const { Pool } = require('pg')
const { createApp } = require('./app')
const { createStore } = require('./db/store')
const { createConversationService } = require('./ai/conversation')
const { createNotifyService } = require('./services/notify')

const local = process.env.XINLI_LOCAL_MODE === '1'
const lanHost = local ? '' : process.env.XINLI_LAN_HOST
const host = local ? '127.0.0.1' : lanHost
const port = Number(process.env.PORT || 3000)
if (!local && !process.env.SESSION_SECRET)
  throw new Error('生产环境必须设置 SESSION_SECRET，确保登录状态可以安全续用')

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const conversation = createConversationService(process.env, fetch, pool)
// 到期提醒：需要配置 WECHAT_NOTIFY_TEMPLATE_ID（订阅消息模板），未配置时自动空实现
const notify = createNotifyService({
  pool,
  appId: process.env.WECHAT_APPID || '',
  appSecret: process.env.WECHAT_APP_SECRET || '',
  templateId: process.env.WECHAT_NOTIFY_TEMPLATE_ID || '',
})
const app = createApp({
  conversation,
  store: createStore(pool),
  appId: process.env.WECHAT_APPID || '',
  appSecret: process.env.WECHAT_APP_SECRET || '',
  sessionSecret: process.env.SESSION_SECRET,
  local,
  notify,
})
const server = app.listen(port, host)
server.on('listening', () => {
  conversation.startWorker()
  notify.start()
  console.log(host ? '后端 http://' + host + ':' + port : 'xinli backend listening on ' + port)
})
server.on('error', (error) => {
  console.error('无法启动后端', error.message)
  process.exitCode = 1
})

function shutdown() {
  conversation.stopWorker()
  notify.stop()
  server.close(async () => {
    await pool.end()
    process.exitCode = 0
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

module.exports = { app, pool, server }
