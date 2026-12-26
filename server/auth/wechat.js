'use strict'

const { digest } = require('../services/plan-service')

function createWechatLogin({ appId, appSecret }) {
  return async function login(code) {
    if (!appId || !appSecret) throw new Error('服务器未配置微信登录参数')
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
    url.search = new URLSearchParams({
      appid: appId,
      secret: appSecret,
      js_code: code,
      grant_type: 'authorization_code',
    })
    const response = await fetch(url)
    const result = await response.json()
    if (!response.ok || result.errcode || !result.openid) throw new Error('微信登录失败，请重试')
    // openid 一并返回给登录路由保存，发送订阅消息（到期提醒）时必须使用
    return { userId: digest(appId + ':' + result.openid).slice(0, 32), openid: result.openid }
  }
}

module.exports = { createWechatLogin }
