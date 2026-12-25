'use strict'

const express = require('express')

function createAuthRouter({ loginWechatCode, session, localUserId = '' }) {
  const router = express.Router()

  router.post('/login', async (req, res) => {
    try {
      if (typeof req.body?.code !== 'string' || !req.body.code)
        return res.status(400).json({ ok: false, message: '登录凭证无效' })
      const userId = await loginWechatCode(req.body.code)
      res.json({ ok: true, token: session.issue(userId) })
    } catch (error) {
      console.error('wechat login failed', error)
      res.status(401).json({ ok: false, message: error.message || '微信登录失败，请重试' })
    }
  })

  router.post('/local', (_req, res) => {
    if (!localUserId) return res.sendStatus(404)
    res.json({ ok: true, token: session.issue(localUserId) })
  })

  return router
}

module.exports = { createAuthRouter }
