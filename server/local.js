'use strict'

const { spawnSync } = require('node:child_process')
const { createHmac, randomBytes } = require('node:crypto')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { networkInterfaces } = require('node:os')
const path = require('node:path')
const { parseEnv } = require('node:util')
const { isLanAddress, writeApiConfig } = require('../configure.cjs')

const root = path.join(__dirname, '..')
const runtime = path.join(root, '.local')
const secretsFile = path.join(runtime, 'secrets.json')

function loadSecrets() {
  mkdirSync(runtime, { recursive: true })
  const secrets = {
    database: randomBytes(32).toString('hex'),
    session: randomBytes(32).toString('hex'),
  }
  try {
    writeFileSync(secretsFile, JSON.stringify(secrets), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  return JSON.parse(readFileSync(secretsFile, 'utf8'))
}

function run(command, args, message, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env })
  if (result.error || result.status !== 0) throw new Error(message, { cause: result.error })
}

try {
  const args = process.argv.slice(2)
  const lanHost = args[0] === '--lan' ? args[1] : undefined
  const port = lanHost ? '3001' : '3000'
  if (args.length && (args.length !== 2 || !isLanAddress(lanHost)))
    throw new Error('用法：npm run local -- --lan <电脑的局域网 IPv4 地址>')
  if (lanHost) {
    if (!Object.values(networkInterfaces()).flat().some((entry) => entry.address === lanHost && !entry.internal))
      throw new Error('指定的 IPv4 地址不在此电脑的网卡上')
    const wechatFile = path.join(runtime, 'wechat.env')
    const secret = process.env.WECHAT_APP_SECRET?.trim() ||
      (existsSync(wechatFile) && parseEnv(readFileSync(wechatFile, 'utf8')).WECHAT_APP_SECRET?.trim())
    if (!secret)
      throw new Error('请在 .local/wechat.env 中配置 WECHAT_APP_SECRET，再启动真机联调')
    process.env.WECHAT_APPID = require('../project.config.json').appid
    process.env.WECHAT_APP_SECRET = secret
  }

  const { database, session } = loadSecrets()
  const aiFile = path.join(runtime, 'ai.env')
  if (existsSync(aiFile)) {
    const config = parseEnv(readFileSync(aiFile, 'utf8'))
    for (const [name, value] of Object.entries(config)) {
      if (name.startsWith('AI_') && process.env[name] === undefined) process.env[name] = value
    }
  }
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://xinli:' + database + '@127.0.0.1:55432/xinli',
    SESSION_SECRET: lanHost ? createHmac('sha256', session).update('xinli-lan-session').digest('hex') : session,
    XINLI_LOCAL_MODE: lanHost ? '0' : '1',
    XINLI_LAN_HOST: lanHost || '',
    PORT: port,
  })
  run(
    'docker',
    ['compose', '-f', 'compose.local.yaml', '-p', 'xinli-local', 'up', '-d', '--wait', '--wait-timeout', '45'],
    '无法启动本地 PostgreSQL。请确认 Docker Desktop 已运行。',
    { ...process.env, XINLI_LOCAL_DB_PASSWORD: database, AI_API_KEY: '', AI_DEEPSEEK_API_KEY: '' },
  )
  run(process.execPath, ['server/db/migrate.js'], '无法初始化本地数据库，请检查上方错误。')
  const { server } = require('./index')
  if (lanHost) {
    server.on('listening', () => {
      writeApiConfig({ baseUrl: 'http://' + lanHost + ':' + port })
      console.log('小程序已切换至局域网地址，并使用微信账号登录。')
    })
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
