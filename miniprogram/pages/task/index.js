const d = require('../../lib/data')

Page({
  ...d.dialog,
  data: {
    portraits: {},
    editing: false,
    popup: false,
    loading: true,
    busy: false,
    error: '',
    ...d.defaultColors,
    changed: false,
    people: [],
    choosingOwner: false,
  },

  onLoad(query) {
    this.id = query.id || ''
    this.planId = query.plan || ''
    this.initialDay = /^\d{4}-\d{2}-\d{2}$/.test(query.day) ? query.day : d.day()
    if (!this.id) {
      this.setData({ isNew: true })
      wx.setNavigationBarTitle({ title: '新建待办' })
    }
  },

  onShow() {
    return this.reload()
  },

  onUnload() {
    this.disposed = true
  },

  async onPullDownRefresh() {
    try {
      await this.reload()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  async reload() {
    if (this.refreshing || this.data.busy || this.disposed) return
    this.refreshing = true
    const loading = !!this.data.error || !(this.data.row || this.data.form)
    this.setData({ loading, error: '', popup: false })
    try {
      await d.sync()
      if (!this.disposed) this.draw()
    } catch (err) {
      if (!this.disposed) this.setData({ error: err.message || '暂时无法读取待办，请检查网络。' })
    } finally {
      this.refreshing = false
      if (!this.disposed) this.setData({ loading: false })
    }
  },

  draw() {
    const data = d.palette()
    if (!this.id) {
      this.p = this.planId ? d.findPlan(this.planId) : null
      if (this.planId && !this.p) return this.unavailable()
      const form = this.data.form || {
        title: '',
        day: this.p && !this.p.private ? this.p.day : this.initialDay,
        time: '',
        steps: '',
        note: '',
        open: false,
        owner: d.me(),
      }
      this.setData(
        Object.assign(data, {
          isNew: true,
          personal: !this.p || !!this.p.private,
          shared: !!this.p && this.p.members.length > 1,
          planName: this.p ? this.p.title : '个人待办',
          editing: true,
          form,
          owners: this.owners(),
          ownerLabel: this.ownerLabel(form.owner),
        }),
      )
      return
    }
    const { p, t } = d.locate(this.id) || {}
    if (!p || !t) return this.unavailable()
    this.p = p
    this.t = t
    const people = p.members.filter((id) => id !== t.owner && id !== d.me()).map((id) => d.person(id))
    d.paintAvatars(
      this,
      people.map((u) => u.id),
    )
    const editing = this.data.editing && d.editable(p, t)
    // A background refresh must not silently rebase an unsaved edit onto another person's changes.
    this.setData(
      Object.assign(data, {
        row: d.presentTask(p, t),
        people,
        owners: this.owners(),
        personal: !!p.private,
        shared: p.members.length > 1,
        planName: p.title,
        editing,
        changed: editing && this.editRev !== p.rev,
        popup: false,
      }),
    )
  },

  unavailable() {
    this.p = this.t = null
    this.setData({ row: null, editing: false, error: '这项内容已移除，或你还没加入这个计划。' })
  },

  owners() {
    if (!this.p || this.p.private || this.p.owner !== d.me()) return []
    return [{ id: -1, name: '待认领' }, ...this.p.members.map((id) =>
      id === d.me() ? { id, name: '我' } : d.person(id))]
  },

  ownerLabel(id) {
    return id === d.me() ? '我' : d.name(id)
  },

  back() {
    wx.navigateBack({ fail: () => d.home() })
  },

  async write(action, extra, success, leave) {
    if (this.data.busy || this.refreshing || this.data.error || this.disposed) return
    const planId = this.p ? this.p.id : ''
    const payload = Object.assign({ planId }, extra || {})
    if (this.id) {
      payload.taskId = this.id
      payload.rev = action === 'editTask' ? this.editRev : this.p.rev
    }
    this.setData({ busy: true })
    try {
      await d.mutate(action, payload)
      if (this.disposed) return
      if (leave) {
        this.back()
        return
      }
      this.draw()
      if (success) d.toast(success)
    } catch (err) {
      if (this.disposed) return
      d.toast(err.message || '暂时没有保存成功，请重试')
      this.setData({ busy: false })
      // Refetch before allowing a retry, including when someone else just claimed the task.
      if (this.id) await this.reload()
      return
    }
    if (!this.disposed) this.setData({ busy: false })
  },

  step(e) {
    if (!d.editable(this.p, this.t) || this.t.done) return
    return this.write('step', { index: Number(e.currentTarget.dataset.i), checked: e.detail.checked })
  },

  toggle() {
    if (!d.editable(this.p, this.t)) return
    return this.write('toggle', {}, this.t.done ? '已恢复待办' : '已完成')
  },

  edit() {
    const t = this.t
    if (this.data.busy || !d.editable(this.p, t)) return
    wx.setNavigationBarTitle({ title: '编辑待办' })
    this.editRev = this.p.rev
    this.setData({
      editing: true,
      changed: false,
      choosingOwner: false,
      ownerLabel: this.ownerLabel(t.owner),
      form: {
        title: t.title,
        day: t.day,
        time: t.time || '',
        owner: t.owner,
        note: t.note || '',
        steps: t.steps.map((s) => s.text).join('\n'),
      },
    })
  },

  assign() {
    this.edit()
    if (this.data.editing && !this.data.busy) this.setData({ choosingOwner: true })
  },

  toggleOwner() {
    if (!this.data.busy) this.setData({ choosingOwner: !this.data.choosingOwner })
  },

  chooseOwner(e) {
    const id = e.currentTarget.dataset.id
    const owner = this.data.owners.find((person) => person.id === id)
    if (owner && !this.data.busy) this.setData({ 'form.owner': id, ownerLabel: owner.name, choosingOwner: false })
  },

  input(e) {
    const field = e.currentTarget.dataset.key
    if (!this.data.busy) this.setData({ ['form.' + field]: e.detail.value })
  },

  unowned(e) {
    this.setData({ 'form.open': e.detail.checked })
  },

  cancel() {
    if (this.data.busy) return
    if (!this.id) return this.back()
    wx.setNavigationBarTitle({ title: '待办详情' })
    this.setData({ editing: false, changed: false })
  },

  save() {
    const f = this.data.form
    if (!f.title.trim()) return d.toast('请填写待办名称')
    if (!f.day) return d.toast('请选择截止日期')
    const task = {
      title: f.title.trim(),
      day: f.day,
      time: f.time || '',
      note: f.note.trim(),
      steps: f.steps
        .split('\n')
        .map((step) => step.trim())
        .filter(Boolean),
    }
    if (this.data.owners.length && this.data.owners.some((person) => person.id === f.owner))
      task.owner = f.owner
    if (!this.id) {
      task.open = !this.data.personal && !!f.open
      return this.write('addTask', { task }, '', true)
    }
    if (!d.editable(this.p, this.t)) return
    if (this.data.changed) {
      return d.ask(
        this,
        '计划已更新',
        '请先核对最新内容。返回详情会放弃当前未保存的修改。',
        '查看详情',
        () => this.cancel(),
      )
    }
    return this.write('editTask', { task }, '', true)
  },

  claim() {
    if (this.t.owner !== -1 || this.t.request || this.t.done) return
    return this.write('claim', {}, '已认领')
  },

  reply(e) {
    if (!this.t.request || this.t.request.to !== d.me()) return
    const ok = e.currentTarget.dataset.answer === 'yes'
    return this.write('replyTransfer', { ok }, ok ? '已接手待办' : '已婉拒')
  },

  show() {
    if (!this.data.busy && !this.p.private) this.setData({ popup: true })
  },

  hide() {
    this.setData({ popup: false })
  },

  transfer(e) {
    const to = e.currentTarget.dataset.id
    if (!d.editable(this.p, this.t) || this.t.done || this.t.request || this.p.private) return
    if (!this.data.people.some((u) => u.id === to)) return
    return this.write('transfer', { to }, '已发起转办，等待对方确认')
  },

  revoke() {
    if (!d.editable(this.p, this.t) || !this.t.request) return
    return this.write('cancelTransfer', {}, '已撤回转办')
  },

  remove() {
    if (!d.editable(this.p, this.t) || this.data.busy) return
    d.ask(this, '删除待办？', '「' + this.t.title + '」和它的步骤将一起移除。', '删除', () =>
      this.write('removeTask', {}, '', true),
    )
  },
})
