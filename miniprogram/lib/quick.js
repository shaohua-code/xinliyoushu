const d = require('./data')
const notify = require('./notify')

// The host page provides the same write/refresh path as its existing checklist.
module.exports = {
  newTask() {
    if (this.data.writing) return
    const locked = this.data.p
    // 只能加入未完成的计划：全部勾选完成的计划不再出现在选择列表
    const options = locked ? [] : d.plans()
      .filter((p) => !p.private && !(p.tasks.length && p.tasks.every((t) => t.done)))
      .map((p) => ({
        id: p.id, title: p.title, date: d.dateLabel(p.day), shared: p.members.length > 1,
      }))
    this.setData({
      quick: {
        title: '', day: locked ? locked.iso : this.data.date, time: '', steps: '', note: '',
        planId: locked ? locked.id : '', planName: locked ? locked.title : '',
        shared: !!locked && locked.members.length > 1, open: false, more: false,
        choosing: false, options,
      },
    })
  },
  closeQuick() {
    if (!this.data.writing) this.setData({ quick: null })
  },
  quickInput(e) {
    if (!this.data.quick || this.data.writing) return
    const key = e.currentTarget.dataset.key
    this.setData({ ['quick.' + key]: key === 'open' ? e.detail.checked : e.detail.value })
  },
  moreQuick() {
    this.setData({ 'quick.more': !this.data.quick.more, 'quick.choosing': false })
  },
  selectPlan() {
    if (wx.hideKeyboard) wx.hideKeyboard()
    this.setData({ 'quick.choosing': true })
  },
  closePlanPicker() {
    if (this.data.quick && this.data.quick.choosing) this.setData({ 'quick.choosing': false })
  },
  choosePlan(e) {
    const plan = this.data.quick.options.find((p) => p.id === e.currentTarget.dataset.id)
    this.setData({
      'quick.choosing': false, 'quick.planId': plan ? plan.id : '',
      'quick.planName': plan ? plan.title : '', 'quick.shared': !!plan && plan.shared, 'quick.open': false,
    })
  },
  async saveQuick() {
    const q = this.data.quick
    if (!q || this.data.writing) return
    const title = q.title.trim()
    if (!title) return d.toast('请输入待办名称')
    const task = {
      title, day: q.day, time: q.time, open: q.shared && q.open,
      steps: q.steps.split('\n').map((v) => v.trim()).filter(Boolean), note: q.note.trim(),
    }
    if (task.steps.length > 50 || task.steps.some((v) => v.length > 280))
      return d.toast('最多 50 步，每步不超过 280 字')
    const subscription = notify.request()
    const result = await this.write('addTask', { planId: q.planId, task })
    if (!result) return
    void notify.grant(subscription)
    this.setData({ quick: null })
    if (!this.data.p && q.day !== this.data.date) this.date({ detail: { value: q.day } })
    d.toast('已添加待办')
  },
}
