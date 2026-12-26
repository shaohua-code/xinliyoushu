const d = require('../../lib/data')
const notify = require('../../lib/notify')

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
    pickingOwner: false,
  },

  onLoad(query) {
    this.id = query.id || ''
    this.planId = query.plan || ''
    this.initialDay = /^\d{4}-\d{2}-\d{2}$/.test(query.day) ? query.day : d.day()
    // 左滑「编辑」入口带 edit=1 进入：详情数据就绪后直接展开编辑表单
    this.openInEdit = query.edit === '1'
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
      const owners = this.owners()
      // 负责人弹层要展示头像，提前把成员头像绘制进 portraits
      d.paintAvatars(this, owners.map((person) => person.id))
      this.setData(
        Object.assign(data, {
          isNew: true,
          personal: !this.p || !!this.p.private,
          shared: !!this.p && this.p.members.length > 1,
          planName: this.p ? this.p.title : '个人待办',
          editing: true,
          form,
          owners,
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
    // 截止提醒：按剩余天数换算一句紧迫提示，已完成的待办不再提示。
    const due = this.deadline(t)
    // 步骤进度：供进度条宽度与完成态使用。
    const stepPercent = t.steps.length ? Math.round((100 * t.steps.filter((s) => s.done).length) / t.steps.length) : 0
    // A background refresh must not silently rebase an unsaved edit onto another person's changes.
    const owners = this.owners()
    // 负责人弹层要展示头像，补齐负责人成员的头像
    d.paintAvatars(this, owners.map((person) => person.id))
    this.setData(
      Object.assign(data, {
        row: d.presentTask(p, t),
        dueHint: due.hint,
        dueTone: due.tone,
        stepPercent,
        people,
        owners,
        personal: !!p.private,
        shared: p.members.length > 1,
        planName: p.title,
        editing,
        changed: editing && this.editRev !== p.rev,
        popup: false,
      }),
    )
    // 来自左滑「编辑」的进入：待办可编辑时直接展开编辑表单，仅触发一次
    if (this.openInEdit) {
      this.openInEdit = false
      if (!this.data.busy && d.editable(p, t)) this.edit()
    }
  },

  unavailable() {
    this.p = this.t = null
    this.setData({ row: null, editing: false, error: '这项内容已移除，或你还没加入这个计划。' })
  },

  // 把截止日期换算成剩余天数提示：已逾期红色、今明两天主题色、其余不提示。
  deadline(t) {
    if (t.done || !/^\d{4}-\d{2}-\d{2}$/.test(t.day)) return { hint: '', tone: '' }
    const toUTC = (iso) => {
      const [y, m, dd] = iso.split('-').map(Number)
      return Date.UTC(y, m - 1, dd)
    }
    const diff = Math.round((toUTC(t.day) - toUTC(d.day())) / 86400000)
    if (diff < 0) return { hint: '已逾期' + -diff + '天', tone: 'over' }
    if (diff === 0) return { hint: '今天到期', tone: 'warn' }
    if (diff === 1) return { hint: '明天到期', tone: 'warn' }
    return { hint: '', tone: '' }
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
    if (this.data.busy || this.refreshing || this.data.error || this.disposed) return false
    const planId = this.p ? this.p.id : ''
    const payload = Object.assign({ planId }, extra || {})
    if (this.id) {
      payload.taskId = this.id
      payload.rev = action === 'editTask' ? this.editRev : this.p.rev
    }
    this.setData({ busy: true })
    try {
      await d.mutate(action, payload)
      if (this.disposed) return true
      if (leave) {
        this.back()
        return true
      }
      this.draw()
      if (success) d.toast(success)
    } catch (err) {
      if (this.disposed) return false
      d.toast(err.message || '暂时没有保存成功，请重试')
      this.setData({ busy: false })
      // Refetch before allowing a retry, including when someone else just claimed the task.
      if (this.id) await this.reload()
      return false
    }
    if (!this.disposed) this.setData({ busy: false })
    return true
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

  // 详情页直接打开责任分配弹层，不跳转编辑页
  openAssign() {
    if (this.data.busy || !this.data.row || !this.data.row.can || !this.data.owners.length) return
    this.editRev = this.p.rev
    this.setData({ pickingOwner: true })
  },

  hidePicking() {
    this.setData({ pickingOwner: false })
  },

  // 详情页直接改责任：选择即保存
  chooseAssign(e) {
    // 成员 id 是字符串 uid，不能转数字，否则指派给真实成员会因 NaN 静默失败
    const id = e.currentTarget.dataset.id
    const t = this.t
    if (this.data.busy || !t || !d.editable(this.p, t)) return
    if (!this.data.owners.some((p) => p.id === id) || id === t.owner) return this.setData({ pickingOwner: false })
    this.setData({ pickingOwner: false })
    return this.write('editTask', { task: this.detailTask({ owner: id }) }, '负责人已更新')
  },

  // 详情页日历选完截止日期直接保存，时间保持不变
  changeDay(e) {
    const value = e.detail.value
    const t = this.t
    if (!value || this.data.busy || !t || !d.editable(this.p, t) || value === t.day) return
    this.editRev = this.p.rev
    return this.write('editTask', { task: this.detailTask({ day: value }) }, '截止时间已更新')
  },

  // 以当前待办构造完整保存载荷，仅覆盖传入的字段
  detailTask(patch = {}) {
    const t = this.t
    const owner = patch.owner !== undefined ? patch.owner : t.owner
    const task = {
      title: t.title,
      day: patch.day || t.day,
      time: t.time || '',
      note: t.note || '',
      steps: t.steps.map((s) => s.text),
    }
    if (this.data.owners.length && this.data.owners.some((p) => p.id === owner)) task.owner = owner
    return task
  },

  // 打开负责人底部弹层
  openOwner() {
    if (!this.data.busy) this.setData({ choosingOwner: true })
  },

  // 弹层关闭（遮罩/关闭按钮）时同步状态
  hideOwner() {
    this.setData({ choosingOwner: false })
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
      const subscription = notify.request()
      return this.write('addTask', { task }, '', true).then((ok) => {
        if (ok) void notify.grant(subscription)
      })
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
    const subscription = notify.request()
    return this.write('editTask', { task }, '', true).then((ok) => {
      if (ok) void notify.grant(subscription)
    })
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
