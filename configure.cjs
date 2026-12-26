const fs = require('node:fs'),
  path = require('node:path'),
  { isIPv4 } = require('node:net')

function isLanAddress(address) {
  return isIPv4(address) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)
}

function writeApiConfig(config) {
  const file = path.join(__dirname, 'miniprogram/api-config.js')
  let notifyTemplateId = ''
  try {
    notifyTemplateId = require(file).notifyTemplateId || ''
  } catch {}
  const output = {
    ...config,
    ...(notifyTemplateId ? { notifyTemplateId } : {}),
  }
  fs.writeFileSync(
    file,
    'module.exports = ' + JSON.stringify(output, null, 2) + '\n',
  )
}

if (require.main === module) {
  const [appid, baseUrl, service, ...extra] = process.argv.slice(2)
  if (extra.length) throw Error('配置参数过多')
  if (appid === '--local' && !baseUrl) {
    writeApiConfig({ baseUrl: 'http://127.0.0.1:3000', local: true })
    console.log('已切换小程序至本机模拟器。')
  } else if (appid === '--cloud') {
    if (!/^[a-zA-Z0-9-]+$/.test(baseUrl || '') || !/^[a-zA-Z0-9_]+$/.test(service || ''))
      throw Error('用法：node configure.cjs --cloud <环境ID> <服务标识>，切勿传入密钥')
    writeApiConfig({ transport: 'anyservice', env: baseUrl, service, local: false })
    console.log('已切换小程序至 CloudBase AnyService，请重新编译。')
  } else {
    if (service) throw Error('HTTPS 配置只需要 AppID 和后端域名')
    if (!/^wx[0-9a-f]{16}$/i.test(appid || '') || !/^https:\/\/[^/]+$/i.test(baseUrl || ''))
      throw Error('请填写小程序 AppID 和后端 HTTPS 域名，切勿传入密钥')
    const cfg = require('./project.config.json')
    fs.writeFileSync(path.join(__dirname, 'project.config.json'), JSON.stringify({ ...cfg, appid }, null, 2) + '\n')
    writeApiConfig({ baseUrl })
    console.log('已更新小程序 AppID 和后端域名配置。')
  }
}

module.exports = { isLanAddress, writeApiConfig }
