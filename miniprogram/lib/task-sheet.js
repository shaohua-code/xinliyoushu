const d = require('./data')

// 步骤查看与待认领的底部弹层：首页「今天」与计划详情共用
module.exports = {
  // 点击步骤进度 chip：底部弹出该待办的步骤清单（只读查看）
  stepTap(e) {
    const { p, t } = d.locate(e.currentTarget.dataset.id)
    if (!p || !t || !t.steps.length) return
    this.setData({
      sheet: {
        type: 'steps',
        title: t.title,
        planName: p.private ? '' : p.title,
        steps: t.steps.map((s) => ({ text: s.text, done: s.done })),
      },
    })
  },
  // 点击「待认领」标签：底部弹出成员列表，点自己直接认领，发起人可顺手分配给伙伴
  claimTap(e) {
    const { p, t } = d.locate(e.currentTarget.dataset.id)
    if (!p || !t || t.owner !== -1 || t.request || t.done) return
    // 首行「待认领」是当前状态；非发起人只能认领给自己，分配给伙伴是发起人权限
    const host = p.owner === d.me()
    const members = [{ id: -1, name: '待认领', disabled: false }].concat(
      p.members.map((id) => ({ id, name: id === d.me() ? '我' : d.name(id), disabled: id !== d.me() && !host })),
    )
    d.paintAvatars(this, p.members)
    this.setData({ sheet: { type: 'claim', title: t.title, taskId: t.id, planId: p.id, owner: -1, members } })
  },
  // 点击负责人：仅计划发起人可弹出成员列表换人，其他成员点击无反应（转让走详情页转办）
  ownerTap(e) {
    const { p, t } = d.locate(e.currentTarget.dataset.id)
    if (!p || !t || t.done || t.request || t.owner === -1) return
    if (p.owner !== d.me()) return
    const members = p.members.map((id) => ({ id, name: id === d.me() ? '我' : d.name(id), disabled: false }))
    d.paintAvatars(this, p.members)
    this.setData({ sheet: { type: 'owner', title: t.title, taskId: t.id, planId: p.id, owner: t.owner, members } })
  },
  closeSheet() {
    if (this.data.sheet) this.setData({ sheet: null })
  },
  // 点击成员行：认领场景点自己走 claim；其余（换人/分配给伙伴）由发起人走 editTask 改负责人
  async claimSheet(e) {
    const s = this.data.sheet
    if (!s || this.data.writing) return
    const id = e.currentTarget.dataset.id
    if (Number(id) === -1) return
    this.setData({ writing: true })
    try {
      if (s.type === 'claim' && id === d.me()) {
        await d.mutate('claim', { planId: s.planId, taskId: s.taskId })
        d.toast('已认领')
      } else {
        const { t } = d.locate(s.taskId)
        // 换人复用 editTask：携带现有内容仅变更负责人，服务端校验发起人权限
        // 服务端 steps 只接受字符串数组，完成状态由服务端按步骤原文匹配保留
        const task = {
          title: t.title,
          day: t.day,
          time: t.time,
          note: t.note,
          steps: t.steps.map((x) => x.text),
          owner: id,
        }
        await d.mutate('editTask', { planId: s.planId, taskId: s.taskId, task })
        d.toast(id === d.me() ? '已换成你负责' : '已分配给 ' + d.name(id))
      }
      this.setData({ sheet: null })
    } catch (err) {
      d.toast(err.message)
      this.setData({ sheet: null })
    }
    this.setData({ writing: false })
    this.draw()
  },
}
