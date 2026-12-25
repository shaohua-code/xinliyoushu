const fs = require('node:fs'),
  path = require('node:path')
const pri = path.join(__dirname, 'miniprogram'),
  td = path.join(__dirname, 'node_modules/tdesign-miniprogram'),
  src = path.join(td, 'miniprogram_dist')
const dist = path.join(pri, 'miniprogram_npm/tdesign-miniprogram')
const read = (f) => fs.readFileSync(f, 'utf8')
const pages = JSON.parse(read(path.join(pri, 'app.json'))).pages
const used = new Set(),
  direct = new Set(),
  libs = new Set(),
  seen = new Set()
function walk(component) {
  let name = component.replace(/^\/?miniprogram_npm\/tdesign-miniprogram\//, '')
  if (seen.has(name)) return
  seen.add(name)
  used.add(name.split('/')[0])
  const cfg = JSON.parse(read(path.join(src, name + '.json')))
  for (let ref of Object.values(cfg.usingComponents || {}))
    walk(path.posix.join(path.posix.dirname(name), ref))
}
for (let page of [...pages, 'components/when/index']) {
  const cfg = JSON.parse(read(path.join(pri, page + '.json'))),
    wxml = read(path.join(pri, page + '.wxml'))
  for (const [key, v] of Object.entries(cfg.usingComponents || {})) {
    if (v.startsWith('/components/')) continue
    walk(v)
    direct.add(key)
    if (!new RegExp('<' + key + '(?:\\s|/?>)').test(wxml)) console.warn('unused', key, page)
  }
}
used.add('common')
function tree(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name))
}
const files = new Map()
function ship(rel) {
  const dir = path.join(src, rel)
  if (!fs.existsSync(dir)) throw Error('missing ' + dir)
  for (const f of tree(dir)) {
    if (f.endsWith('.ts')) continue
    const outfile = path.join(dist, path.relative(src, f))
    let data = fs.readFileSync(f)
    if (f.endsWith('.js')) {
      let code = data
        .toString()
        .replace(/(from\s*|require\(\s*|import\s*)["']([a-z0-9@_/-]+)["']/gi, (full, pre, mod) => {
          const file = fs.existsSync(path.join(src, 'miniprogram_npm', mod + '.js')) ? mod : mod + '/index'
          if (!fs.existsSync(path.join(src, 'miniprogram_npm', file + '.js'))) return full
          libs.add(mod.split('/')[0])
          const target = path
            .relative(path.dirname(f), path.join(src, 'miniprogram_npm', file))
            .replaceAll('\\', '/')
          return pre + '"' + (target.startsWith('.') ? '' : './') + target + '"'
        })
      for (const m of code.matchAll(/(?:from\s*|require\(\s*|import\s*)["'](\.[^"']+)["']/g)) {
        const num = path.relative(src, path.resolve(path.dirname(f), m[1])).split(path.sep)[0]
        if (
          num !== 'miniprogram_npm' &&
          num !== '..' &&
          fs.existsSync(path.join(src, num)) &&
          fs.statSync(path.join(src, num)).isDirectory()
        )
          used.add(num)
      }
      data = Buffer.from(code)
    }
    files.set(outfile, data.toString('utf8'))
  }
}
for (const cmp of used) ship(cmp)
for (const lib of libs) ship('miniprogram_npm/' + lib)

// Retain referenced component files and transitive scripts, styles and templates.
const visited = new Set()
function follow(base) {
  const file = [base, base + '.js', path.join(base, 'index.js')].find((f) => files.has(f))
  if (!file) throw Error('Missing component dependency: ' + base)
  if (visited.has(file)) return
  visited.add(file)
  const code = files.get(file)
  if (file.endsWith('.json')) return
  const refs = code.matchAll(
    /(?:\bfrom\s*|\bimport\s*|\brequire\(\s*|@import\s*|\bsrc\s*=\s*)["'](\.[^"']+)["']/g,
  )
  for (const [, ref] of refs) follow(path.resolve(path.dirname(file), ref))
}
for (const name of seen) {
  const file = path.join(dist, name)
  for (const ext of ['.json', '.wxml', '.wxss', '.js']) {
    if (ext !== '.wxss' || files.has(file + ext)) follow(file + ext)
  }
}
for (const name of ['locale/zh_CN.js', 'miniprogram_npm/dayjs/locale/zh-cn.js'])
  follow(path.join(dist, name))
const iconFile = path.join(dist, 'icon/icon.wxss')
// Include every literal icon name from the app, TDesign templates and JS, plus runtime choices.
const appFiles = ['components', 'lib', 'pages'].flatMap((name) => tree(path.join(pri, name)))
const source = [
  ...appFiles.map(read),
  ...[...visited].filter((x) => x !== iconFile).map((x) => files.get(x)),
].join('\n')
const names = new Set(source.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g))
for (const key of [
  'close',
  'close-circle-filled',
  'error',
  'error-circle-filled',
  'check',
  'check-1',
  'check-circle-filled',
  'remove-1',
  'minus',
  'time',
  'calendar',
  'image-error',
  'image',
  'loading',
  'add',
  'user',
  'more',
  'refresh',
  'search',
  'info-circle',
  'help-circle',
  'success',
  'delete',
  'edit',
  'share',
  'user-add',
  'home',
  'setting',
])
  names.add(key)
for (const dir of ['left', 'right', 'up', 'down'])
  for (const pre of ['arrow-', 'chevron-', 'caret-']) {
    names.add(pre + dir)
    names.add(pre + dir + '-filled')
  }
if (!process.argv.includes('--full-icons')) {
  const small = files
    .get(iconFile)
    .split('\n')
    .filter((line) => {
      const match = /^\.t-icon-([a-z0-9-]+):before\{/.exec(line)
      return !match || names.has(match[1])
    })
    .join('\n')
  files.set(iconFile, small)
}
// The upstream icon stylesheet uses this TDesign release's code points.
const iconFont = fs.readFileSync(path.join(__dirname, 'tools/tdesign-icons.ttf')).toString('base64')
const iconStyles = files.get(iconFile)
const remoteFontFace = /@font-face\{font-family:t;[^}]*\/icon\/0\.4\.6\/fonts\/t\.ttf[^}]*\}/
if (!remoteFontFace.test(iconStyles)) {
  throw new Error('The TDesign icon font version has changed. Update tools/tdesign-icons.ttf.')
}
files.set(
  iconFile,
  iconStyles.replace(
    remoteFontFace,
    '@font-face{font-family:t;src:url(data:font/ttf;charset=utf-8;base64,' + iconFont + ') format("truetype");font-weight:400;font-style:normal;}',
  ),
)
for (const filename of visited) {
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(filename, files.get(filename))
}
fs.copyFileSync(path.join(td, 'LICENSE'), path.join(dist, 'LICENSE'))
console.log(
  'TDesign',
  direct.size,
  'direct components,',
  visited.size,
  'runtime files,',
  files.get(iconFile).split(':before{').length - 1,
  'icon mappings',
)
