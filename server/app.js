'use strict'

const crypto = require('node:crypto')
const express = require('express')
const { digest } = require('./services/plan-service')
const { createSession } = require('./auth/session')
const { createWechatLogin } = require('./auth/wechat')
const { createAuthRouter } = require('./routes/auth')
const { createDataRouter } = require('./routes/data')
const { createPlanGenerator } = require('./ai/plan-generator')
const { createConversationService } = require('./ai/conversation')
const { createSpeechService } = require('./ai/speech')

function createApp({
  store,
  appId,
  appSecret,
  sessionSecret,
  local = false,
  generatePlan = createPlanGenerator(),
  conversation = createConversationService(),
  transcribe = createSpeechService(),
}) {
  const app = express()
  const session = createSession(sessionSecret || crypto.randomBytes(32).toString('hex'))
  const localUserId = local ? digest('xinli-local-user').slice(0, 32) : ''

  app.disable('x-powered-by')
  if (local) {
    app.use((req, res, next) => {
      if (req.get('host') !== '127.0.0.1:' + req.socket.localPort) return res.sendStatus(403)
      next()
    })
  }
  app.use(express.json({ limit: '256kb' }))
  app.use('/api/auth', createAuthRouter({
    loginWechatCode: createWechatLogin({ appId, appSecret }),
    session,
    localUserId,
  }))
  app.use('/api/data', createDataRouter({ store, session, generatePlan, conversation, transcribe }))
  app.get('/healthz', (_req, res) => res.json({ ok: true }))
  return app
}

module.exports = { createApp }
