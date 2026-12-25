const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const src = (file) => fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8')
let c
vm.runInNewContext(src('components/when/index.js'), {
  Component: (spec) => {
    c = spec
  },
  setTimeout,
  clearTimeout,
  wx: { hideKeyboard() {} },
})
function init(props) {
  const values = Object.fromEntries(Object.entries(c.properties).map(([k, v]) => [k, v.value]))
  const events = []
  const inst = {
    data: Object.assign({}, values, c.data, props),
    events,
    setData(o) {
      Object.assign(this.data, o)
    },
    triggerEvent(name, detail) {
      assert.equal(name, 'change')
      this.events.push(detail.value)
    },
    ...c.methods,
  }
  const { value, mode, placeholder } = inst.data
  c.observers['value, mode, placeholder'].call(inst, value, mode, placeholder)
  inst.open()
  return inst
}
const confirm = (inst, value) => {
  inst.close({ detail: { trigger: 'confirm-btn' } })
  inst.confirm({ detail: { value } })
}
test('日期和时间弹层在共享组件内已注册，且所有下级组件都已打包', () => {
  const used = new Set()
  function checkComponent(file) {
    if (used.has(file)) return
    used.add(file)
    const config = JSON.parse(src(file + '.json'))
    const markup = src(file + '.wxml')
    assert.ok(src(file + '.js').length, file)
    for (const [, tag] of markup.matchAll(/<(t-[\w-]+)\b/g)) {
      const target = config.usingComponents?.[tag]
      assert.ok(target, file + ' 未注册 ' + tag)
      checkComponent(target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(file), target))
    }
  }
  checkComponent('components/when/index')
  assert.ok(used.has('miniprogram_npm/tdesign-miniprogram/date-time-picker/date-time-picker'))
})

test('TDesign date-time-picker and AI date/time bindings', () => {
  assert.match(src('components/when/index.wxml'), /<t-date-time-picker\s/)
  assert.match(src('components/when/index.wxml'), /<root-portal/)
  assert.match(src('components/when/index.wxml'), /bind:confirm="confirm"/)
  assert.match(src('components/when/index.wxml'), /bind:cancel="hide"/)
  assert.match(src('components/when/index.wxml'), /bind:close="close"/)
  assert.equal(JSON.parse(src('pages/ai/index.json')).usingComponents['xl-when'], '/components/when/index')
  assert.doesNotMatch(src('pages/ai/index.wxml'), /<picker\s/)
  for (const field of ['date', 'draft.day', 'draft.time']) {
    assert(
      src('pages/ai/index.wxml')
        .split('\n')
        .some(
          (line) =>
            line.includes('<xl-when ') &&
            line.includes('data-key="' + field + '"') &&
            line.includes('bind:change="input"'),
        ),
    )
  }
})
test('Clear time emits one empty string, cancel keeps the original', () => {
  const d = init({ mode: 'time', value: '22:55' })
  d.close({ detail: { trigger: 'cancel-btn' } })
  d.hide()
  assert.deepEqual(d.events, [])
  assert.equal(d.data.value, '22:55')
  d.open()
  d.clearTime()
  d.clearTime()
  assert.deepEqual(d.events, [''])
  c.lifetimes.detached.call(d)
})
test('Time wheels include both boundary minutes', () => {
  for (const t of ['00:00', '09:00', '12:10', '23:59']) {
    const d = init({ mode: 'time', value: t })
    assert.equal(d.data.selected, t)
    assert.equal(d.data.format, 'HH:mm')
    assert.deepEqual(Array.from(d.data.wheelMode), [null, 'minute'])
    assert.equal(d.data.min, '2000-01-01 00:00:00')
    assert.equal(d.data.max, '2000-01-01 23:59:59')
    confirm(d, '24:00')
    assert.equal(d.data.visible, true)
    confirm(d, t)
    assert.deepEqual(d.events, [t])
    assert.equal(d.data.visible, false)
    c.lifetimes.detached.call(d)
  }
})
test('日历模式挂载面板并把选择转换为日期', () => {
  const d = init({ calendar: true, mode: 'date', value: '2027-02-27' })
  assert.equal(d.data.calVisible, true)
  assert.equal(d.data.calValue, new Date(2027, 1, 27, 12).getTime())
  d.calendarChange({ detail: { value: new Date(2027, 1, 28, 12).getTime() } })
  assert.deepEqual(d.events, ['2027-02-28'])
  assert.equal(d.data.calVisible, false)
  c.lifetimes.detached.call(d)
})
test('日历模式遵守 start 边界，非法选择不触发变更', () => {
  const d = init({ calendar: true, value: '2027-02-27', start: '2027-02-28' })
  assert.equal(d.data.calValue, new Date(2027, 1, 28, 12).getTime())
  d.calendarChange({ detail: { value: 'not-a-number' } })
  d.calendarChange({ detail: { value: new Date(2027, 1, 20, 12).getTime() } })
  assert.deepEqual(d.events, [])
  c.lifetimes.detached.call(d)
})
test('表单内的时间滚轮可选择任意小时和分钟，取消保留原时间', () => {
  const d = init({ mode: 'time', inlineTime: true, value: '08:17' })
  assert.deepEqual(Array.from(d.data.clockValue), ['08', '17'])
  assert.equal(d.data.hours.length, 24)
  assert.equal(d.data.minutes.length, 60)
  d.closeClock()
  assert.deepEqual(d.events, [])
  d.open()
  d.confirmClock({ detail: { value: ['22', '43'] } })
  assert.deepEqual(d.events, ['22:43'])
  d.open()
  d.clearClock()
  assert.deepEqual(d.events, ['22:43', ''])
})
test('Empty time shows 全天 only, unconfirmed default time has no effect', () => {
  const d = init({ mode: 'time', value: '' })
  assert.equal(d.data.displayText, '全天')
  assert.equal(d.data.selected, '09:00')
  d.close({ detail: { trigger: 'overlay' } })
  assert.deepEqual(d.events, [])
  c.lifetimes.detached.call(d)
})
test('Date picker clamps to start and rejects impossible dates', () => {
  const d = init({ value: '2027-02-27', start: '2027-02-28', compact: true })
  assert.equal(d.data.selected, '2027-02-28')
  assert.match(d.data.displayText, /2月27日 周六/)
  assert.equal(d.data.format, 'YYYY-MM-DD')
  assert.equal(d.data.wheelMode, 'date')
  confirm(d, '2027-02-26')
  confirm(d, '2027-02-29')
  assert.deepEqual(d.events, [])
  confirm(d, '2028-02-29')
  assert.deepEqual(d.events, ['2028-02-29'])
  c.lifetimes.detached.call(d)
})
test('Date without minimum respects earlier stored days and resists accidental clear', () => {
  const d = init({ value: '2005-01-01' })
  assert.equal(d.data.selected, '2005-01-01')
  d.clearTime()
  assert.deepEqual(d.events, [])
  d.close({ detail: { trigger: 'overlay' } })
  assert.equal(d.data.visible, false)
  c.lifetimes.detached.call(d)
})
