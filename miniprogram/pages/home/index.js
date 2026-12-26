const d = require('../../lib/data')
const rowSwipe = require('../../lib/rowswipe')
const taskSheet = require('../../lib/task-sheet')
const quickTask = require('../../lib/quick')
// Anchor at local noon so week boundaries survive clock and year changes.
function weekOf(value, scheduled) {
  const [year, month, day] = value.split('-').map(Number)
  const monday = new Date(year, month - 1, day, 12)
  monday.setDate(day - (monday.getDay() + 6) % 7)
  return Array.from('一二三四五六日', (label, offset) => {
    const date = new Date(monday)
    date.setDate(date.getDate() + offset)
    const iso = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((n) => String(n).padStart(2, '0')).join('-')
    return { label, iso, number: date.getDate(), scheduled: scheduled.has(iso), text: d.dateLabel(iso) }
  })
}
function jobState(status) {
  const states = {
    整理中: ['generating', '整理中'],
    等你回答: ['waiting', '等你补充'],
    确认草稿: ['ready', '待确认'],
    生成失败: ['error', '需要重试'],
    待生成: ['pending', '待生成'],
  }
  return states[status] || ['pending', status || '待处理']
}

Page({
  ...d.dialog,
  ...quickTask,
  ...rowSwipe,
  ...taskSheet,
  data: {
    portraits: {},
    panel: '',
    samples: [
      { name: '周末露营', cover: 'camp' },
      { name: '家庭出游', cover: 'trip' },
      { name: '生日聚会', cover: 'party' },
      { name: '孩子春游', cover: 'school' },
    ],
    loading: true,
    error: '',
    ...d.defaultColors,
    tab: 'today',
    tabs: ['today', 'plans', 'me'],
    names: ['今天', '计划', '我的'],
    icons: ['calendar', 'task', 'user'],
    expanded: false,
    filters: ['进行中', '已完成', '待处理'],
    swipeId: '',
    swipeOffset: 0,
    dragging: false,
    filter: 0,
    colors: d.colors,
    themes: d.themes,
  },
  onLoad(o) {
    if (this.data.tabs.includes(o.tab)) this.setData({ tab: o.tab })
    if (o.tab === 'people') {
      // 先停留在骨架屏，等首页渲染就绪后再跳伙伴页，避免首帧闪现
      this.setData({ tab: 'me' })
      this.pendingPeople = true
    }
    this.setData({ date: d.day() })
  },
  onReady() {
    if (this.pendingPeople) {
      this.pendingPeople = false
      wx.navigateTo({ url: '/pages/community/index?type=people' })
    }
  },
  onShow() {
    // 跨天回来时只跟随原先的「今天」，保留用户主动查看的其他日期。
    const today = d.day()
    if (this.data.date === this.data.today && this.data.date !== today && !this.data.quick)
      this.setData({ date: today, expanded: false })
    this.stopWatchingJobs?.()
    this.stopWatchingJobs = d.onJobsChanged(() => this.draw())
    return this.refresh()
  },
  async refresh() {
    if (this.refreshing) return
    this.refreshing = true
    this.setData({ syncing: true, loading: this.data.loading || !!this.data.error })
    try {
      await d.sync()
      this.setData({ error: '' })
      this.draw()
    } catch (e) {
      this.setData({ error: e.message })
    } finally {
      this.refreshing = false
      this.setData({ loading: false, syncing: false })
      wx.stopPullDownRefresh()
    }
  },
  onPullDownRefresh() {
    this.refresh()
  },
  onHide() {
    this.stopWatchingJobs?.()
    this.closeJobSwipe()
    this.clearUndo()
  },
  onUnload() {
    this.onHide()
  },
  draw() {
    const all = d.plans(),
      rows = [],
      scheduled = new Set(),
      notes = d.notifications()
    all.forEach((p) =>
      p.tasks.forEach((t) => {
        if (!t.done) scheduled.add(t.day)
        if (t.day === this.data.date) rows.push(d.taskSummary(p, t))
      }),
    )
    rows.sort((a, b) => Number(a.done) - Number(b.done) || a.time.localeCompare(b.time))
    const plans = this.data.filter === 2 ? [] : all.filter((p) => !p.private).map((p) => {
      const { note, ...item } = d.presentPlan(p)
      return item
    }).filter((p) => (p.count > 0 && p.done === p.count) === (this.data.filter === 1))
      .sort((a, b) => (this.data.filter ? -1 : 1) * a.iso.localeCompare(b.iso))
    if (this.data.tab === 'plans')
      d.paintAvatars(this, plans.flatMap((p) => p.members.slice(0, 3).map((u) => u.id)))
    const leftCount = rows.filter((t) => !t.done).length
    const today = d.day()
    const [year, month, day] = this.data.date.split('-').map(Number)
    this.setData({
      ...d.palette(),
      week: weekOf(this.data.date, scheduled),
      otherYear: year !== Number(today.slice(0, 4)) ? year : '',
      dayNumber: day,
      monthNumber: month,
      weekLabel: '周' + '日一二三四五六'[new Date(year, month - 1, day).getDay()],
      pendingCount: notes.length,
      rows, leftCount, plans,
      progress: rows.length ? Math.round((rows.length - leftCount) * 100 / rows.length) : 0,
      today,
      jobs: d.jobs().map((j) => {
        const [state, status] = jobState(j.status)
        return { title: j.title || j.text, id: j.id, status, state }
      }),
      theme: d.db.theme,
    })
  },
  goTab(e) {
    const tab = e.detail.value
    if (!this.data.tabs.includes(tab) || this.data.tab === tab) return
    this.closeJobSwipe()
    this.clearUndo()
    this.setData({ tab, filter: 0 })
    this.draw()
    this.refresh()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  filter(e) {
    const filter = Number(e.currentTarget.dataset.i)
    this.closeJobSwipe()
    if (this.data.filter === filter) return
    this.setData({ filter })
    this.draw()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  date(e) {
    if (e.detail.value === this.data.date) return
    this.clearUndo()
    this.setData({ date: e.detail.value, expanded: false })
    this.draw()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  chooseDay(e) {
    if (this.swipeEndedAt && e.timeStamp - this.swipeEndedAt < 250) return
    this.date({ detail: { value: e.currentTarget.dataset.day } })
  },
  weekStart(e) {
    this.swipeEndedAt = 0
    this.weekTouch = e.touches.length === 1 ? e.touches[0] : null
  },
  weekEnd(e) {
    const start = this.weekTouch
    this.weekTouch = null
    const end = e.changedTouches[0]
    if (!start || !end || e.touches.length) return
    const dx = end.pageX - start.pageX
    const dy = end.pageY - start.pageY
    if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    this.swipeEndedAt = e.timeStamp
    this.moveWeek(dx < 0 ? 7 : -7)
  },
  moveWeek(days) {
    this.date({ detail: { value: this.addDays(this.data.date, days) } })
  },
  addDays(iso, days) {
    const [y, m, d] = iso.split('-').map(Number)
    const date = new Date(y, m - 1, d, 12)
    date.setDate(date.getDate() + days)
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((n) => String(n).padStart(2, '0')).join('-')
  },
  expandDone() {
    this.setData({ expanded: !this.data.expanded })
  },
  ai(e) {
    d.go('ai', e.currentTarget.dataset.id || '')
  },
  openJob(e) {
    const job = d.getJob(e.currentTarget.dataset.id)
    if (!job) return
    if (this.jobMoved) {
      this.jobMoved = false
      return
    }
    if (this.data.swipeId) {
      this.closeJobSwipe()
      return
    }
    d.go('ai', job.id)
  },
  jobTouchStart(e) {
    const id = e.currentTarget.dataset.id
    const touch = e.touches?.[0]
    if (!touch || !id) return
    this.jobMoved = false
    if (this.data.swipeId !== id) this.closeJobSwipe()
    this.jobTouch = { id, startX: touch.pageX, startY: touch.pageY, initial: this.data.swipeOffset, axis: '' }
  },
  jobTouchMove(e) {
    const current = this.jobTouch
    const touch = e.touches?.[0]
    if (!current || !touch || e.currentTarget.dataset.id !== current.id) return
    const dx = touch.pageX - current.startX
    const dy = touch.pageY - current.startY
    if (!current.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8)
      current.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y'
    if (current.axis === 'y') {
      this.jobMoved = true
      this.closeJobSwipe()
      return
    }
    if (current.axis !== 'x') return
    this.jobMoved = true
    const offset = Math.max(-84, Math.min(0, current.initial + dx))
    this.setData({ swipeId: current.id, swipeOffset: offset, dragging: true })
  },
  jobTouchEnd() {
    const current = this.jobTouch
    if (!current) return
    this.jobTouch = null
    if (current.axis !== 'x') return
    if (this.data.swipeOffset > -42) return this.closeJobSwipe()
    this.setData({ swipeOffset: -84, dragging: false })
  },
  jobTouchCancel() {
    this.closeJobSwipe()
  },
  closeJobSwipe() {
    this.jobTouch = null
    if (this.data.swipeId) this.setData({ swipeId: '', swipeOffset: 0, dragging: false })
  },
  deleteJob(e) {
    const id = e.currentTarget.dataset.id
    const job = d.getJob(id)
    this.closeJobSwipe()
    if (!job || this.data.question) return
    const name = Array.from(job.title || job.text || '未命名草稿')
    const label = name.slice(0, 28).join('') + (name.length > 28 ? '…' : '')
    d.ask(this, '删除草稿？', '「' + label + '」删除后无法恢复。', '删除', () => {
      d.drop(id)
      this.draw()
    })
  },
  // 计划卡左滑删除：发起人删除整个计划，普通成员仅退出计划
  removePlanRow(e) {
    this.closeRowSwipe()
    const p = d.findPlan(e.currentTarget.dataset.id)
    if (!p) return
    const host = p.owner === d.me()
    d.ask(
      this,
      host ? '删除这个计划？' : '退出这个计划？',
      host ? '「' + p.title + '」和它的全部待办将一起移除。' : '你将不再参与「' + p.title + '」。',
      host ? '删除' : '退出',
      () => this.write('deletePlan', { planId: p.id }),
    )
  },
  plan(e) {
    d.go('plan', e.currentTarget.dataset.id)
  },
  task(e) {
    d.go('task', e.currentTarget.dataset.id)
  },

  async write(action, params) {
    if (this.saving) return
    this.saving = true
    this.setData({ writing: true })
    try {
      const result = await d.mutate(action, params)
      this.draw()
      return result
    } catch (err) {
      d.toast(err.message)
      await this.refresh()
    } finally {
      this.saving = false
      this.setData({ writing: false })
    }
  },
  check(e) {
    const id = e.currentTarget.dataset.id,
      { p, t } = d.locate(id)
    if (this.saving || !p || !d.editable(p, t)) return
    if (t.request)
      return d.ask(this, '完成这项待办？', '完成后将取消正在进行的转办申请。', '确认完成', () => this.toggleTask(p, t))
    return this.toggleTask(p, t)
  },
  async toggleTask(p, t) {
    this.clearUndo()
    const params = { planId: p.id, taskId: t.id, rev: p.rev }
    this.pendingToggle = params
    const result = await this.write('toggle', params)
    if (this.pendingToggle !== params) return
    this.pendingToggle = null
    if (!result || t.done || t.request) return
    const updated = d.locate(t.id)
    if (!updated.t?.done || updated.p.rev !== params.rev + 1) return
    this.setData({ undo: { ...params, rev: updated.p.rev, title: t.title } })
    this.undoTimer = setTimeout(() => this.clearUndo(), 5000)
  },
  clearUndo() {
    this.pendingToggle = null
    clearTimeout(this.undoTimer)
    if (this.data.undo) this.setData({ undo: null })
  },
  undoDone() {
    const undo = this.data.undo
    if (!undo || this.saving) return
    this.clearUndo()
    const { p, t } = d.locate(undo.taskId)
    if (!t?.done || p.id !== undo.planId || p.rev !== undo.rev || !d.editable(p, t))
      return d.toast('待办已更新，请查看最新状态')
    return this.toggleTask(p, t)
  },
  profile() {
    d.go('profile')
  },
  theme(e) {
    d.db.theme = +e.currentTarget.dataset.id
    d.save()
    this.draw()
    this.closePanel()
  },
  community(e) {
    const type = e.currentTarget.dataset.type === 'people' ? 'people' : 'messages'
    wx.navigateTo({ url: '/pages/community/index?type=' + type })
  },
  panel(e) {
    this.setData({ panel: e.currentTarget.dataset.panel || '' })
  },
  closePanel() {
    this.setData({ panel: '' })
  },
  privacy() {
    const fail = () => d.toast('暂时无法打开隐私保护指引')
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail })
    else fail()
  },
})
