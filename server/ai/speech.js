'use strict'

const { asr: { v20190614: { Client } } } = require('tencentcloud-sdk-nodejs-asr')
const { ModelError } = require('./model-client')

const maxAudioBytes = 128 * 1024

function createSpeechService({ ASR_SECRET_ID, ASR_SECRET_KEY } = process.env) {
  const secretId = ASR_SECRET_ID?.trim()
  const secretKey = ASR_SECRET_KEY?.trim()
  if (!secretId || !secretKey) return null

  const client = new Client({
    credential: { secretId, secretKey },
    profile: { httpProfile: { reqTimeout: 10 } },
  })
  const recent = new Map()
  const pending = new Set()

  return async function transcribe(userId, audio) {
    if (typeof audio !== 'string' || !audio.length || audio.length % 4 ||
        audio.length > Math.ceil(maxAudioBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio))
      throw new ModelError('录音无效，请重新录制', 400)
    const data = Buffer.from(audio, 'base64')
    if (!data.length || data.length > maxAudioBytes || data.toString('base64') !== audio)
      throw new ModelError('录音无效，请重新录制', 400)

    const now = Date.now()
    for (const [id, limit] of recent) {
      if (limit.until <= now) recent.delete(id)
    }
    const limit = recent.get(userId) || { until: now + 60_000, count: 0 }
    if (limit.count >= 6 || pending.has(userId))
      throw new ModelError('语音请求太频繁，请稍后再试', 429)
    if (pending.size >= 8) throw new ModelError('语音识别繁忙，请稍后再试', 503)

    limit.count++
    recent.set(userId, limit)
    pending.add(userId)
    try {
      const result = await client.SentenceRecognition({
        EngSerViceType: '16k_zh',
        SourceType: 1,
        VoiceFormat: 'mp3',
        Data: audio,
        DataLen: data.length,
      })
      return { text: (result.Result || '').trim() }
    } catch (error) {
      console.warn('speech recognition failed', { code: error.code, requestId: error.requestId })
      throw new ModelError('没能完成语音识别，请重试或用文字输入', 502)
    } finally {
      pending.delete(userId)
    }
  }
}

module.exports = { createSpeechService }
