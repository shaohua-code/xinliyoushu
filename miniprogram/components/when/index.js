const pad = (n) => ('0' + n).slice(-2)
const day = (d) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
const validDay = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && day(new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8), 12)) === s
const validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)
const clockOptions = (count, unit) => Array.from({ length: count }, (_, i) => ({ label: pad(i) + ' ' + unit, value: pad(i) }))
function textDay(s) {
  const now = new Date(),
    d = new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8), 12)
  const prefix = now.getFullYear() === d.getFullYear() ? '' : d.getFullYear() + '年'
  return prefix + (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + '日一二三四五六'[d.getDay()]
}
// ISO 日期转为正午时间戳，避免时区偏移导致日期漂移
const stamp = (s) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d, 12).getTime()
}

Component({
  properties: {
    mode: { type: String, value: 'date' },
    value: { type: String, value: '' },
    start: { type: String, value: '' },
    end: { type: String, value: '' },
    label: { type: String, value: '' },
    placeholder: { type: String, value: '' },
    compact: { type: Boolean, value: false },
    inlineTime: { type: Boolean, value: false },
    accent: { type: String, value: '' },
    // 日历面板模式（日期场景推荐），关闭时走滚轮选择
    calendar: { type: Boolean, value: false },
  },
  data: {
    displayText: '',
    mounted: false,
    visible: false,
    calMounted: false,
    calVisible: false,
    calMin: 0,
    calMax: 0,
    calValue: 0,
    clockVisible: false,
    popupProps: { zIndex: 13501, overlayProps: { zIndex: 13500 } },
  },
  observers: {
    'value, mode, placeholder'(value, mode, placeholder) {
      const displayText =
        mode === 'time'
          ? validTime(value)
            ? value
            : placeholder || '全天'
          : validDay(value)
            ? textDay(value)
            : placeholder || '选择日期'
      this.setData({ displayText })
    },
  },
  lifetimes: {
    detached() {
      clearTimeout(this.unmountTimer)
    },
  },
  methods: {
    open() {
      const { mode, value, start, end, calendar } = this.data
      if (calendar && mode !== 'time') return this.openCalendar(value, start, end)
      const time = mode === 'time'
      if (time && this.data.inlineTime) {
        if (this.data.clockVisible) return this.closeClock()
        if (typeof wx !== 'undefined' && wx.hideKeyboard) wx.hideKeyboard()
        return this.setData({
          clockVisible: true,
          clockValue: (validTime(value) ? value : '09:00').split(':'),
          hours: clockOptions(24, '时'),
          minutes: clockOptions(60, '分'),
        })
      }
      const today = day(new Date())
      // Use a full fixed day for the time-only wheel, so every minute is available.
      const min = time ? '2000-01-01 00:00:00' : validDay(start) ? start : '1900-01-01'
      let selected = time ? (validTime(value) ? value : '09:00') : validDay(value) ? value : today
      if (!time && selected < min) selected = min
      const max = time ? '2000-01-01 23:59:59' : Math.max(2100, +selected.slice(0, 4)) + '-12-31'
      clearTimeout(this.unmountTimer)
      if (typeof wx !== 'undefined' && wx.hideKeyboard) wx.hideKeyboard()
      this.setData({
        mounted: true,
        visible: true,
        selected,
        min,
        max,
        wheelMode: time ? [null, 'minute'] : 'date',
        format: time ? 'HH:mm' : 'YYYY-MM-DD',
      })
    },
    // 日历面板默认开放前后两年，超出的场景用 start/end 收窄
    openCalendar(value, start, end) {
      const today = day(new Date())
      const now = new Date()
      const min = validDay(start) ? start : day(new Date(now.getFullYear() - 2, now.getMonth(), 1))
      const max = validDay(end) ? end : day(new Date(now.getFullYear() + 2, now.getMonth() + 1, 0))
      let selected = validDay(value) ? value : today
      if (selected < min) selected = min
      if (selected > max) selected = max
      clearTimeout(this.unmountTimer)
      if (typeof wx !== 'undefined' && wx.hideKeyboard) wx.hideKeyboard()
      this.setData({
        calMounted: true,
        calVisible: true,
        calMin: stamp(min),
        calMax: stamp(max),
        calValue: stamp(selected),
      })
    },
    hideCal() {
      if (!this.data.calVisible) return
      this.setData({ calVisible: false })
      this.unmountTimer = setTimeout(() => this.setData({ calMounted: false }), 320)
    },
    calendarChange(e) {
      const raw = Array.isArray(e.detail.value) ? e.detail.value[0] : e.detail.value
      if (!Number.isFinite(raw)) return
      const value = day(new Date(raw))
      const { calMin, calMax } = this.data
      if (!validDay(value) || value < day(new Date(calMin)) || value > day(new Date(calMax))) return
      this.hideCal()
      this.triggerEvent('change', { value })
    },
    calendarClose() {
      this.hideCal()
    },
    hide() {
      if (!this.data.visible) return
      this.setData({ visible: false })
      this.unmountTimer = setTimeout(() => this.setData({ mounted: false }), 320)
    },
    close(e) {
      // TDesign delivers close before confirm, so only dismiss early on cancel.
      if (e.detail.trigger !== 'confirm-btn') this.hide()
    },
    confirm(e) {
      const value = e.detail.value
      const { visible, mode, min, max } = this.data
      if (!visible) return
      const valid = mode === 'time' ? validTime(value) : validDay(value) && value >= min && value <= max
      if (!valid) return
      this.hide()
      this.triggerEvent('change', { value })
    },
    clearTime() {
      if (!this.data.visible || this.data.mode !== 'time') return
      this.hide()
      this.triggerEvent('change', { value: '' })
    },
    closeClock() {
      this.setData({ clockVisible: false })
    },
    confirmClock(e) {
      const value = e.detail.value.join(':')
      if (!this.data.clockVisible || !validTime(value)) return
      this.closeClock()
      this.triggerEvent('change', { value })
    },
    clearClock() {
      if (!this.data.clockVisible) return
      this.closeClock()
      this.triggerEvent('change', { value: '' })
    },
  },
})
