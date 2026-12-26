'use strict'

const express = require('express')
const { execute, Notice } = require('../services/plan-service')
const { ModelError } = require('../ai/model-client')
const { createGenerationJobs } = require('../ai/generation-jobs')
const { setTimeout: wait } = require('node:timers/promises')

function publicTurn(turn) {
  return { ...turn, messages: turn.messages.map((message) => message.internal ? { ...message, content: '' } : message) }
}

// 每段只传变化的进度。短连接结束后仍可用 aiStatus 读取最终结果。
async function streamProgress(res, conversation, userId, input) {
  const deadline = Date.now() + 12000
  let last = ''
  res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
  while (!res.destroyed && Date.now() < deadline) {
    const turn = await conversation.get(userId, input)
    const line = JSON.stringify({ turnId: turn.turnId, status: turn.status, events: turn.events, preview: turn.preview })
    if (line !== last) {
      // 小程序不同基础库对 TextDecoder 的支持不同，按 ASCII 分帧可安全拼接任意字节边界。
      res.write(line.replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n')
      last = line
    }
    if (turn.status !== 'running') break
    await wait(320)
  }
  res.end()
}

function createDataRouter({ store, session, generatePlan, conversation, transcribe, notify }) {
  const router = express.Router()
  const jobs = createGenerationJobs(generatePlan)

  router.post('/', async (req, res) => {
    const userId = session.verify(req.get('authorization')?.replace(/^Bearer\s+/i, ''))
    if (!userId)
      return res.status(401).json({ ok: false, message: '登录状态已失效，请重新打开小程序' })
    try {
      const input = req.body || {}
      let data
      if (input.action === 'voiceStatus') {
        data = { available: !!transcribe }
      } else if (input.action === 'transcribeSpeech') {
        if (!transcribe) throw new ModelError('语音输入暂未开通', 503)
        data = await transcribe(userId, input.audio)
      } else if (input.action === 'generatePlan') {
        data = input.jobId === undefined ? await generatePlan(userId, input) : jobs.start(userId, input)
      } else if (input.action === 'generationStatus') {
        data = jobs.get(userId, input.jobId)
      } else if (input.action === 'aiWatch') {
        return await streamProgress(res, conversation, userId, input)
      } else if (input.action === 'aiDrop' && conversation.drop) {
        data = await conversation.drop(userId, input)
      } else if (['aiStart', 'aiReply', 'aiRetry', 'aiRevise', 'aiStatus'].includes(input.action)) {
        const method = { aiStart: 'start', aiReply: 'reply', aiRetry: 'retry', aiRevise: 'revise', aiStatus: 'get' }
        data = publicTurn(await conversation[method[input.action]](userId, input))
      } else if (input.action === 'grantNotify') {
        // 前端订阅授权成功后上报，为到期提醒增加一条可发送额度
        data = await notify.grant(userId)
      } else {
        data = await execute(store, userId, input)
        // 负责人变更保存成功后，立即给新负责人推送服务通知；
        // 自己改给自己、或推送失败都不影响本次保存的响应
        if (data.assigned) {
          const change = data.assigned
          delete data.assigned
          if (change.userId !== userId) notify.assigned(input.planId, change).catch((error) => console.error('notify assign failed', error.message))
        }
        if (input.action === 'snapshot' && conversation.list) data.conversations = await conversation.list(userId)
      }
      res.json({ ok: true, data })
    } catch (error) {
      if (res.headersSent) return res.end()
      if (error instanceof Notice) return res.status(400).json({ ok: false, message: error.message })
      if (error instanceof ModelError) return res.status(error.status).json({ ok: false, message: error.message })
      console.error('backend operation failed', error)
      res.status(500).json({ ok: false, message: '服务器暂时不可用，请稍后重试' })
    }
  })

  return router
}

module.exports = { createDataRouter }
