const conf = require('../api-config')

// 到期提醒的订阅消息模板 ID：在 mp.weixin.qq.com「订阅消息」申请模板后填入
// 模板需包含：待办内容(thing)、提醒时间(time)、备注(thing)，与后端 notify.js 的字段一一对应
const TEMPLATE_ID = conf.local ? '' : conf.notifyTemplateId || ''

// Must be called directly from the action that requests consent.
// The caller can wait for its main operation before granting the quota.
function request() {
  if (!TEMPLATE_ID || !wx.requestSubscribeMessage) return Promise.resolve(false)
  return new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds: [TEMPLATE_ID],
      success: (result) => resolve(result[TEMPLATE_ID] === 'accept'),
      fail: () => resolve(false),
    })
  })
}

async function grant(accepted) {
  try {
    if (!await accepted) return false
  } catch {
    return false
  }
  // Import lazily to avoid the data.js -> notify.js cycle.
  const { call, refreshSession } = require('./data')
  try {
    if (refreshSession) await refreshSession()
    await call('grantNotify', {})
    return true
  } catch {
    return false
  }
}

function askNotify() {
  return grant(request())
}

module.exports = { request, grant, askNotify }
