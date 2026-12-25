const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../miniprogram/pages/profile')
const code = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
const source = fs.readFileSync(path.join(root, 'index.wxml'), 'utf8')
const event = (detail) => ({ detail })
function setup(overrides = {}) {
  let page
  const data = {
    saved: [],
    toasts: [],
    nav: 0,
    sizes: [],
    images: [],
    self: { name: '微信用户', hasProfile: false, avatar: '' },
  }
  const api = {
    ready: async () => {},
    palette: () => ({ self: data.self, accent: '#f46152', soft: '#fff0e0' }),
    toast: (title) => data.toasts.push(title),
    saveProfile: async (attrs) => {
      data.saved.push({ ...attrs })
    },
    ...overrides,
  }
  const canvas = {
    createImage() {
      return {
        width: 600,
        height: 800,
        set src(file) {
          file ? this.onload() : this.onerror()
        },
      }
    },
    getContext() {
      return { fillRect() {}, drawImage() {} }
    },
  }
  const wx = {
    createSelectorQuery() {
      return {
        select() {
          return this
        },
        fields() {
          return this
        },
        exec(cb) {
          cb([{ node: canvas }])
        },
      }
    },
    canvasToTempFilePath(opts) {
      data.sizes.push(opts.destWidth)
      assert.equal(opts.fileType, 'jpg')
      opts.success({ tempFilePath: 'wxfile://test-' + opts.destWidth })
    },
    getFileSystemManager() {
      return { readFile: (opts) => opts.success({ data: data.images.shift() }) }
    },
    navigateBack() {
      data.nav++
    },
  }
  const portrait = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.resolve(root, '../../lib/portrait.js'), 'utf8'), { wx, module: portrait })
  vm.runInNewContext(code, {
    wx,
    require: (name) => name === '../../lib/portrait' ? portrait.exports : api,
    Page: (p) => {
      page = p
    },
  })
  page.setData = (attrs) => Object.assign(page.data, attrs)
  return { page, data, api }
}
test('微信原生昵称输入与头像选择事件', () => {
  const { page } = setup()
  assert.match(source, /<input [^>]*type="nickname"/)
  assert.match(source, /bindchange="input"/)
  assert.match(source, /open-type="chooseAvatar"/)
  assert.match(source, /type="submit"/)
  for (const m of source.matchAll(/bind:?[a-z]+="([a-zA-Z]+)"/g))
    assert.equal(typeof page[m[1]], 'function')
})
test('cancel and rejected nickname do not post', async () => {
  const { page: p, data: d } = setup()
  await p.onLoad()
  assert.equal(p.data.nickname, '')
  await p.choose(event({}))
  await p.chooseError(event({ errMsg: 'chooseAvatar:fail cancel' }))
  assert.equal(d.toasts.length, 0)
  p.input(event({ value: '小满' }))
  p.review(event({ pass: false }))
  p.input(event({ value: '小满' }))
  await p.save(event({ value: { nickname: '小满' } }))
  p.cancel()
  assert.equal(d.nav, 1)
  assert.equal(d.saved.length, 0)
})
test('昵称检查超时保留输入，微信重试通过后可保存', async () => {
  const { page, data } = setup()
  await page.onLoad()
  page.input(event({ value: '小满' }))
  page.review(event({ pass: false, timeout: true }))
  assert.equal(page.data.nickname, '小满')
  assert.match(page.data.nameIssue, /超时/)
  await page.save(event({ value: {} }))
  assert.equal(data.saved.length, 0)
  page.review(event({ pass: true, timeout: false }))
  await page.save(event({ value: {} }))
  assert.equal(data.saved[0].name, '小满')
})
test('temporary path stays local, width fallback, submit once', async () => {
  const { page: p, data: d } = setup()
  await p.onLoad()
  d.images.push('A'.repeat(81924), '/9j/abc=')
  await p.choose(event({ avatarUrl: 'wxfile://temporary' }))
  assert.deepEqual(d.sizes, [192, 128])
  assert.equal(d.saved.length, 0)
  p.input(event({ value: '阿青' }))
  p.review(event({ pass: true }))
  const submit = () => p.save(event({ value: { nickname: ' 小雨 ' } }))
  await Promise.all([submit(), submit()])
  assert.deepEqual(d.saved, [{ name: '小雨', avatarData: '/9j/abc=' }])
  assert.equal(d.nav, 1)
})
test('oversized image never uploaded, existing avatar retained', async () => {
  const { page: p, data: d } = setup()
  d.self = { hasProfile: true, avatar: 'https://cdn.example/avatar.jpg', name: '明天' }
  await p.onLoad()
  d.images = Array(3).fill('A'.repeat(82000))
  await p.choose(event({ avatarUrl: 'wxfile://temporary' }))
  assert.equal(p.data.preview, 'https://cdn.example/avatar.jpg')
  assert.equal(d.toasts.length, 1)
  await p.save(event({ value: {} }))
  assert.deepEqual(d.saved, [{ name: '明天', avatarData: undefined }])
})
test('remove, network error, retry', async () => {
  const { page: p, data: d, api } = setup()
  d.self = { name: '心田', hasProfile: true, avatar: 'https://cdn.example/avatar.jpg' }
  await p.onLoad()
  p.remove()
  const send = api.saveProfile
  api.saveProfile = async () => {
    throw Error('后端读写失败（setUser，-501001），请查看服务器日志')
  }
  await p.save(event({ value: {} }))
  assert.match(p.data.failure, /setUser，-501001/)
  assert(!p.data.saving)
  api.saveProfile = send
  await p.save(event({ value: {} }))
  assert.deepEqual(d.saved, [{ name: '心田', avatarData: null }])
})
test('failed load can retry', async () => {
  const { page: p, api } = setup({
    ready: async () => {
      throw Error('load')
    },
  })
  await p.onLoad()
  assert(p.data.loadFailed)
  api.ready = async () => {}
  await p.reload()
  assert(!p.data.loadFailed)
  assert(!p.data.loading)
})

test('已保存的微信资料自动回填，手动修改昵称时保留头像', async () => {
  const { page, data } = setup()
  data.self = { name: '小禾', avatar: 'https://cdn.example/avatar.jpg', hasProfile: true }
  await page.onLoad()
  assert.equal(page.data.nickname, '小禾')
  assert.equal(page.data.preview, 'https://cdn.example/avatar.jpg')
  assert.equal(page.data.showAudience, false)
  page.toggleAudience()
  assert.equal(page.data.showAudience, true)
  page.input(event({ value: '小禾同学' }))
  assert.equal(data.saved.length, 0)
  await page.save(event({ value: {} }))
  assert.deepEqual(data.saved, [{ name: '小禾同学', avatarData: undefined }])
})
