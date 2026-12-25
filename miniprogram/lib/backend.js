const conf = require('../api-config')

const cloud = conf.transport === 'anyservice'
const scope = cloud
  ? ['anyservice', conf.env, conf.service].join(':')
  : ['http', conf.local ? 'local' : 'wechat', conf.baseUrl].join(':')
let initialized = false

function initialize() {
  if (!cloud) {
    if (!conf.baseUrl || /example\.com$/i.test(conf.baseUrl)) throw Error('请先配置后端 HTTPS 域名')
    return
  }
  if (conf.local || !conf.env || !/^[a-zA-Z0-9_]+$/.test(conf.service || ''))
    throw Error('请先配置正确的云环境和服务标识')
  if (!wx.cloud?.init || !wx.cloud?.callContainer) throw Error('当前微信版本暂不支持，请升级微信后重试')
  if (!initialized) {
    try { wx.cloud.init({ env: conf.env }) } catch {
      throw Error('云开发初始化失败，请确认小程序已关联云环境')
    }
    initialized = true
  }
}

function send(path, data, header = {}) {
  return new Promise((resolve, reject) => {
    initialize()
    const options = { method: 'POST', timeout: 15000, data, header }
    if (cloud) {
      // The origin credential belongs in CloudBase, never in the mini-program.
      let pending
      try {
        pending = wx.cloud.callContainer({
          ...options,
          config: { env: conf.env },
          path,
          header: {
            'Content-Type': 'application/json',
            ...header,
            'X-WX-SERVICE': 'tcbanyservice',
            'X-AnyService-Name': conf.service,
          },
        })
      } catch (error) {
        reject(connectionError(error))
        return
      }
      Promise.resolve(pending).then(resolve, (error) => reject(connectionError(error)))
    } else {
      wx.request({
        ...options,
        url: conf.baseUrl + path,
        success: resolve,
        fail: (error) => reject(connectionError(error)),
      })
    }
  })
}

function connectionError(error) {
  const timeout = /timeout|超时/i.test(error?.errMsg || error?.message || '')
  const failure = Error(timeout ? '请求超时，请稍后重试' : '无法连接服务器，请稍后重试')
  failure.transport = true
  return failure
}

module.exports = { cloud, scope, initialize, send }
