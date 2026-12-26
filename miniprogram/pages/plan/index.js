const d = require('../../lib/data')
const quickTask = require('../../lib/quick')
const rowSwipe = require('../../lib/rowswipe')
const taskSheet = require('../../lib/task-sheet')
const shareImage = '/assets/hero.png'
const expiry = (n) => {
  const t = new Date(n)
  return (
    t.getMonth() +
    1 +
    '月' +
    t.getDate() +
    '日 ' +
    ('0' + t.getHours()).slice(-2) +
    ':' +
    ('0' + t.getMinutes()).slice(-2)
  )
}
Page({
  ...d.dialog,
  ...quickTask,
  ...rowSwipe,
  ...taskSheet,
  data: { portraits: {}, popup: false, metaText: '', partners: [], ...d.defaultColors },
  onLoad(o) {
    this.id = o.id
    wx.hideShareMenu()
  },
  async onShow() {
    await this.reload()
    if (this.resumeInvite) {
      this.resumeInvite = false
      if (!this.data.error && d.user(d.me()).hasProfile) await this.show()
    }
  },
  onPullDownRefresh() {
    return this.reload()
  },
  async reload() {
    if (this.syncing) return
    this.syncing = true
    if (this.data.error) this.setData({ error: '', p: null })
    try {
      await d.sync()
      this.draw()
    } catch (e) {
      this.setData({ error: e.message })
    } finally {
      this.syncing = false
      wx.stopPullDownRefresh()
    }
  },
  draw() {
    const p = d.findPlan(this.id)
    if (!p) return this.setData({ error: '计划不存在或尚未加入' })
    this.p = p
    const ordered = p.tasks.slice().sort((a, b) => Number(a.done) - Number(b.done) ||
      a.day.localeCompare(b.day) || a.time.localeCompare(b.time))
    const rows = ordered.map((t, i) => {
      const row = d.taskSummary(p, t)
      if (!t.done && (!i || ordered[i - 1].day !== t.day)) {
        const delta = d.leadDays(t.day, p.day)
        row.section = delta > 0 ? '提前 ' + delta + ' 天' : delta === 0 ? '计划当天' : '计划后 ' + (-delta) + ' 天'
        row.sectionDate = d.dateLabel(t.day)
      }
      return row
    })
    if (
      this.ticket &&
      !p.invites.some((i) => i.id === this.ticket.inviteId && !i.by && i.until > Date.now())
    )
      this.invalidateTicket()
    d.paintAvatars(this, p.members.slice(0, 5).concat(p.invites.map((i) => i.by).filter(Boolean)))
    const view = d.presentPlan(p)
    // 可直接添加的伙伴：其他计划里合作过、且尚未加入本计划的成员（附合作计划数）
    const known = new Set(p.members)
    const partnerCounts = new Map()
    for (const other of d.plans()) {
      if (other.id === p.id) continue
      for (const uid of other.members) {
        if (uid === d.me() || known.has(uid)) continue
        partnerCounts.set(uid, (partnerCounts.get(uid) || 0) + 1)
      }
    }
    const partners = Array.from(partnerCounts, ([id, common]) => ({ ...d.person(id), common }))
    d.paintAvatars(this, partners.map((u) => u.id))
    // 信息行摘要：待办数、提前准备、待认领拼成一行，避免卡片内容分散
    const metaText = [
      view.count ? view.count + ' 项待办' : '',
      view.preparation,
      view.members.length > 1 && view.unclaimed ? view.unclaimed + ' 项待认领' : '',
    ].filter(Boolean).join(' · ')
    this.setData({
      ...d.palette(),
      error: '',
      p: view,
      metaText,
      partners,
      rows,
      expanded: this.data.expanded == null ? p.tasks.length > 0 && p.tasks.every((t) => t.done) : this.data.expanded,
      pending: p.invites.map((i) => ({ ...i, name: d.name(i.by), expiry: expiry(i.until) })),
    })
  },
  expandDone() {
    this.setData({ expanded: !this.data.expanded })
  },
  async write(action, fields = {}) {
    if (this.lock || this.syncing) return
    this.lock = true
    this.setData({ writing: true })
    try {
      const r = await d.mutate(action, { ...fields, planId: this.id, rev: this.p.rev })
      this.draw()
      return r
    } catch (e) {
      d.toast(e.message)
      await this.reload()
    } finally {
      this.lock = false
      this.setData({ writing: false })
    }
  },
  async show() {
    if (!this.p || this.p.private || this.p.owner !== d.me() || this.data.making || this.data.writing) return
    if (d.localMode || wx.getDeviceInfo?.()?.platform === 'devtools') {
      wx.showModal({
        title: '请在手机微信邀请',
        content: d.localMode
          ? '当前连接的是本机账号。使用真机联调版或正式版，双方用各自的微信登录后即可邀请。'
          : '请在手机微信打开小程序，再从微信分享面板选择好友。',
        showCancel: false,
      })
      return
    }
    if (!d.user(d.me()).hasProfile)
      return d.ask(this, '先让朋友认出你', '填写昵称后再发邀请。头像可以稍后再选。', '填写资料', () => {
        this.resumeInvite = true
        d.go('profile')
      })
    this.setData({ making: true })
    if (
      !this.ticket ||
      !this.p.invites.some((i) => i.id === this.ticket.inviteId && !i.by && i.until > Date.now())
    )
      this.ticket = await this.write('invite')
    if (this.ticket) {
      const cover = this.data.p.cover || shareImage
      this.shareImage = await new Promise((resolve) => {
        wx.getImageInfo({ src: cover, success: ({ path }) => resolve(path || cover), fail: () => resolve(cover) })
      })
    }
    this.setData({ popup: !!this.ticket, making: false })
    clearTimeout(this.expiryTimer)
    if (this.ticket)
      this.expiryTimer = setTimeout(
        () => this.invalidateTicket(),
        Math.max(0, this.ticket.until - Date.now()),
      )
  },
  onUnload() {
    clearTimeout(this.expiryTimer)
  },
  invalidateTicket() {
    this.ticket = null
    if (this.data.popup) {
      this.hide()
      d.toast('这张邀请已失效，请重新邀请')
    }
  },
  hide() {
    clearTimeout(this.expiryTimer)
    if (this.openedShare) this.ticket = null
    this.openedShare = false
    this.setData({ popup: false })
  },
  async addPartner(e) {
    // 把合作过的伙伴直接加入计划，无需邀请卡与申请流程
    if (this.data.writing) return
    const userId = e.currentTarget.dataset.id
    const added = await this.write('addPartner', { userId })
    if (added) {
      d.toast('伙伴已加入计划')
      this.hide()
    }
  },
  onShareAppMessage(e) {
    if (e.from === 'button' && this.data.popup && this.ticket && this.ticket.until > Date.now()) {
      const ticket = this.ticket
      // Opening the WeChat share sheet does not confirm delivery.
      this.openedShare = true
      return {
        title: d.name(d.me()) + ' 邀你一起完成「' + this.p.title + '」',
        imageUrl: this.shareImage || shareImage,
        path: '/pages/join/index?planId=' + this.id + '&code=' + ticket.code,
      }
    }
    return { title: '心里有数，一起安排生活', path: '/pages/home/index', imageUrl: shareImage }
  },
  review(e) {
    return this.write('review', { inviteId: e.currentTarget.dataset.id, ok: true })
  },
  revoke(e) {
    const inviteId = e.currentTarget.dataset.id
    d.ask(this, '结束这张邀请？', '这张卡片将无法再用于加入计划。', '确认', () =>
      this.write('revoke', { inviteId }),
    )
  },
  task(e) {
    d.go('task', e.currentTarget.dataset.id)
  },
  check(e) {
    const id = e.currentTarget.dataset.id,
      { p, t } = d.locate(id)
    if (p && d.editable(p, t)) return this.write('toggle', { taskId: id })
  },
  copy() {
    const p = this.p
    wx.setClipboardData({
      data: [
        p.title + ' · ' + d.dateLabel(p.day),
        ...p.tasks.map(
          (t) => (t.done ? '☑ ' : '□ ') + t.title + '　' + d.name(t.owner) + ' ' + t.day + ' ' + t.time,
        ),
      ].join('\n'),
    })
  },
  async date(e) {
    if (await this.write('date', { day: e.detail.value })) d.toast('已改计划日期，待办日期保持不变')
  },
})
