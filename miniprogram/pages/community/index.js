const d = require('../../lib/data')
const rowSwipe = require('../../lib/rowswipe')

Page({
  ...d.dialog,
  ...rowSwipe,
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
  // 伙伴行左滑移除：从所有由我发起、且含该伙伴的计划中一并移除
  removePartnerRow(e) {
    this.closeRowSwipe()
    const partner = this.data.partners.find((x) => x.id === e.currentTarget.dataset.id)
    if (!partner || this.data.writing) return
    d.ask(
      this,
      '删除这位伙伴？',
      partner.name + ' 将从你们共同的 ' + partner.common + ' 个计划中移出，TA 名下未完成的待办会退回待认领。',
      '删除',
      async () => {
        this.setData({ writing: true })
        try {
          const r = await d.mutate('removePartner', { userId: partner.id })
          d.toast(r && r.removed ? '已移出共同计划' : '没有可移除的计划')
        } catch (err) {
          d.toast(err.message)
        } finally {
          this.setData({ writing: false })
        }
        this.draw()
      },
    )
  },
  openContext(e) {
    const { kind, id, pid } = e.currentTarget.dataset
    if (kind === 'review') d.go('plan', pid)
    else d.go('task', id)
  },
  async reply(e) {
    if (this.data.writing) return
    const { id, kind, ok, pid } = e.currentTarget.dataset
    const params = { planId: pid, ok: ok === 'yes' }
    this.setData({ writing: true, replyingId: id, replyingOk: ok === 'yes' })
    try {
      if (kind === 'review') await d.mutate('review', { ...params, inviteId: id })
      else await d.mutate('replyTransfer', { ...params, taskId: id })
      this.draw()
      d.toast(ok === 'yes' ? (kind === 'review' ? '伙伴已加入' : '已接手待办') : '已婉拒')
    } catch (err) {
      d.toast(err.message)
      await this.refresh()
    } finally {
      this.setData({ writing: false, replyingId: '', replyingOk: false })
    }
  },
})
