const d = require('../../lib/data')

Page({
  data: { ...d.defaultColors, portraits: {}, loading: true, error: '', people: false },
  onLoad(options) {
    if (options.type === 'people') {
      this.setData({ people: true })
      wx.setNavigationBarTitle({ title: '我的伙伴' })
    }
  },
  onShow() {
    return this.refresh()
  },
  onPullDownRefresh() {
    return this.refresh()
  },
  async refresh() {
    if (this.refreshing) return
    this.refreshing = true
    if (this.data.error) this.setData({ error: '', loading: true })
    try {
      await d.sync()
      this.draw()
    } catch (err) {
      this.setData({ error: err.message })
    } finally {
      this.refreshing = false
      this.setData({ loading: false })
      wx.stopPullDownRefresh()
    }
  },
  draw() {
    const counts = new Map()
    if (this.data.people) {
      for (const plan of d.plans()) {
        for (const id of plan.members) {
          if (id !== d.me()) counts.set(id, (counts.get(id) || 0) + 1)
        }
      }
    }
    const partners = Array.from(counts, ([id, common]) => ({ ...d.person(id), common }))
    const notes = this.data.people ? [] : d.notifications()
    d.paintAvatars(this, partners.map((u) => u.id).concat(notes.map((n) => n.from.id)))
    this.setData({ ...d.palette(), partners, notes })
  },
  plans() {
    d.home('plans')
  },
  async reply(e) {
    if (this.data.writing) return
    const { id, kind, ok, pid } = e.currentTarget.dataset
    const params = { planId: pid, ok: ok === 'yes' }
    this.setData({ writing: true })
    try {
      if (kind === 'review') await d.mutate('review', { ...params, inviteId: id })
      else await d.mutate('replyTransfer', { ...params, taskId: id })
      this.draw()
      d.toast(ok === 'yes' ? (kind === 'review' ? '伙伴已加入' : '已接手待办') : '已婉拒')
    } catch (err) {
      d.toast(err.message)
      await this.refresh()
    } finally {
      this.setData({ writing: false })
    }
  },
})
