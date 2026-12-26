const d = require('../../lib/data')
const notify = require('../../lib/notify')
Page({
  ...d.dialog,
  data: { ...d.defaultColors },
  onLoad(o) {
    wx.hideShareMenu()
    this.info = { planId: o.planId, code: o.code }
  },
  onShow() {
    return this.reload()
  },
  onHide() {
    this.stopPolling()
  },
  onUnload() {
    this.stopPolling()
  },
  onPullDownRefresh() {
    return this.reload()
  },
  async reload() {
    if (this.loading) return
    this.loading = true
    if (this.data.error) this.setData({ error: '', preview: null })
    try {
      await d.sync()
      const r = await d.call('preview', this.info)
      if (r.member) {
        this.stopPolling()
        return wx.redirectTo({ url: '/pages/plan/index?id=' + r.planId })
      }
      this.setData({ ...d.palette(), preview: r, error: '', dateText: d.dateLabel(r.day) })
      // 申请待审时开启轮询，状态变化无需手动刷新
      if (r.waiting) this.armPolling()
      else this.stopPolling()
    } catch (e) {
      this.setData({ error: e.message })
    } finally {
      this.loading = false
      wx.stopPullDownRefresh()
    }
  },
  // 手动查看进度：带 loading 反馈，结束后提示当前状态
  async progress() {
    if (this.data.checking) return
    this.setData({ checking: true })
    try {
      await this.reload()
      if (!this.data.error && this.data.preview?.waiting) d.toast('已刷新，仍在等待发起人确认')
    } finally {
      this.setData({ checking: false })
    }
  },
  armPolling() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      if (!this.loading) this.progress()
    }, 30000)
  },
  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  },
  profile() {
    d.go('profile')
  },
  home() {
    d.home()
  },
  async apply() {
    if (this.data.submitting) return
    const subscription = notify.request()
    this.setData({ submitting: true })
    try {
      await d.call('apply', this.info)
      void notify.grant(subscription)
      await this.reload()
    } catch (e) {
      d.toast(e.message)
    } finally {
      this.setData({ submitting: false })
    }
  },
  withdraw() {
    d.ask(this, '撤回申请？', '撤回后需要朋友重新发送邀请。', '撤回', async () => {
      try {
        await d.call('withdraw', this.info)
        d.home()
      } catch (e) {
        d.toast(e.message)
      }
    })
  },
})
