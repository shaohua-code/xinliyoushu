'use strict'

const crypto = require('node:crypto')

function createSession(secret) {
  function sign(payload) {
    return crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  }

  function issue(userId) {
    const payload = Buffer.from(
      JSON.stringify({ uid: userId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 }),
    ).toString('base64url')
    return payload + '.' + sign(payload)
  }

  function verify(token) {
    if (typeof token !== 'string') return ''
    const parts = token.split('.')
    if (parts.length !== 2 || !parts[0] || !parts[1]) return ''
    const expected = Buffer.from(sign(parts[0]))
    const actual = Buffer.from(parts[1])
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return ''
    try {
      const value = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
      // Keep cached sessions valid across the refactor.
      const expiration = value?.exp ?? value?.expiresAt
      const userId = value?.uid ?? value?.userId
      return typeof expiration === 'number' && expiration > Date.now() && typeof userId === 'string' ? userId : ''
    } catch {
      return ''
    }
  }

  return { issue, verify }
}

module.exports = { createSession }
