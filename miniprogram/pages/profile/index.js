const d = require('../../lib/data')
const thumbnail = require('../../lib/portrait')
function leave() {
  wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index?tab=me' }) })
}

Page({
  data: {
    loading: true,
    loadFailed: false,
    saving: false,
    processing: false,
    showAudience: false,
    preview: '',
    nickname: '',
    failure: '',
    nameIssue: '',
    ...d.defaultColors,
  },
  onLoad() {
    this.closed = false
    return this.reload()
  },
  async reload() {
    this.setData({ loading: true, loadFailed: false })
    try {
      await d.ready()
      if (this.closed) return
      const { self, accent, soft, mark, button, active, pressed } = d.palette()
      this.storedAvatar = !!self.avatar
      this.avatarData = undefined
      this.setData({
        accent, soft, mark, button, active, pressed,
        loading: false,
        nickname: self.hasProfile ? self.name : '',
        preview: self.avatar || '',
      })
    } catch (err) {
      if (!this.closed) this.setData({ loading: false, loadFailed: true })
    }
  },
  onUnload() {
    this.closed = true
    this.avatarData = undefined
  },
  input(e) {
    const nickname = e.detail.value
    if (typeof nickname === 'string' && nickname !== this.data.nickname) {
      this.setData({ nickname, nameIssue: '', failure: '' })
    }
  },
  review(e) {
    if (e.detail.timeout) this.setData({ nameIssue: '微信昵称检查超时，请重新点开昵称框后再试。' })
    else if (e.detail.pass === false)
      this.setData({ nameIssue: '昵称未通过微信检查，请换一个。' })
    else if (e.detail.pass) this.setData({ nameIssue: '' })
  },
  chooseError(e) {
    if (!/cancel|deny|取消/i.test(e.detail.errMsg || '')) d.toast('选择失败，请再试一次')
  },
  async choose(e) {
    const src = e.detail.avatarUrl
    if (!src || this.data.processing || this.data.saving) return
    this.setData({ processing: true, failure: '' })
    try {
      const image = await thumbnail(src)
      if (this.closed) return
      this.avatarData = image.data
      this.setData({ preview: image.preview })
    } catch (err) {
      if (!this.closed) d.toast('未能处理头像，请重新选择')
    } finally {
      if (!this.closed) this.setData({ processing: false })
    }
  },
  remove() {
    if (this.data.saving || this.data.processing) return
    this.avatarData = this.storedAvatar ? null : undefined
    this.setData({ preview: '', failure: '' })
  },
  toggleAudience() {
    this.setData({ showAudience: !this.data.showAudience })
  },
  privacy() {
    const fail = () => d.toast('暂时无法打开隐私保护指引，请稍后再试')
    if (!wx.openPrivacyContract) return fail()
    wx.openPrivacyContract({ fail })
  },
  cancel() {
    if (!this.data.saving) leave()
  },
  async save(e) {
    const st = this.data
    if (st.saving || st.processing || st.loading || st.loadFailed || st.nameIssue) return
    const fields = e.detail.value || {}
    const name = (typeof fields.nickname === 'string' ? fields.nickname : st.nickname).trim()
    if (!name || Array.from(name).length > 20) {
      this.setData({ nameIssue: '请输入 1 至 20 个字的昵称。' })
      return
    }
    this.setData({ saving: true, failure: '' })
    try {
      await d.saveProfile({ name, avatarData: this.avatarData })
      if (!this.closed) leave()
    } catch (err) {
      if (!this.closed)
        this.setData({
          saving: false,
          failure: err.message || '保存失败，请稍后重试。',
        })
    }
  },
})
