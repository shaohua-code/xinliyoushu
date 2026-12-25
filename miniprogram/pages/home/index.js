const d = require('../../lib/data')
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
  data: {
    portraits: {},
    panel: '',
    samples: ['周末露营', '家庭出游', '生日聚会', '孩子春游'],
    creating: false,
    newPlan: false,
    planName: '',
    planDate: '',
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
    this.setData({
      ...d.palette(),
      week: weekOf(this.data.date, scheduled),
      pendingCount: notes.length,
      rows, leftCount, plans,
      progress: rows.length ? Math.round((rows.length - leftCount) * 100 / rows.length) : 0,
      today: d.day(),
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
    this.setData({ date: e.detail.value, expanded: false })
    this.draw()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  chooseDay(e) {
    this.date({ detail: { value: e.currentTarget.dataset.day } })
  },
  // 翻周：整周平移 7 天后复用日期选中逻辑
  shiftWeek(e) {
    this.chooseDay({ currentTarget: { dataset: { day: this.addDays(this.data.date, +e.currentTarget.dataset.d) } } })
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
  newPlanForm() {
    this.closeJobSwipe()
    this.setData({ newPlan: true, planName: '', planDate: this.data.tab === 'today' ? this.data.date : d.day() })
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
    if (p && d.editable(p, t)) return this.write('toggle', { planId: p.id, taskId: t.id, rev: p.rev })
  },
  closeForm() {
    if (!this.data.creating) this.setData({ newPlan: false })
  },
  updateName(e) {
    this.setData({ planName: e.detail.value })
  },
  updateDate(e) {
    this.setData({ planDate: e.detail.value })
  },
  async createPlan() {
    if (this.data.creating || this.saving) return
    const title = this.data.planName.trim()
    if (!title) return d.toast('请给计划起个名字')
    this.setData({ creating: true })
    try {
      const x = await this.write('create', {
        plan: { title, kind: 'other', day: this.data.planDate, tasks: [] },
      })
      if (x) {
        this.setData({ newPlan: false, filter: 0 })
        this.draw()
        d.go('plan', x.planId)
      }
    } finally {
      this.setData({ creating: false })
    }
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
  example(e) {
    wx.navigateTo({ url: '/pages/ai/index?example=' + e.currentTarget.dataset.i })
  },
})
