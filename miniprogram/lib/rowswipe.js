const d = require('./data')

// 列表行左滑手势与操作：编辑跳详情编辑态，删除确认后直接移除（首页与计划详情共用）
module.exports = {
  rowSwipeStart(e) {
    const id = e.currentTarget.dataset.id
    const touch = e.touches?.[0]
    if (!touch || !id) return
    // 已完成的待办不开放左滑操作（删除仅面向未完成），保持行静止
    if (e.currentTarget.dataset.done) return
    if (this.data.rowSwipeId !== id && this.data.rowSwipeId) this.setData({ rowSwipeId: '', rowSwipeOffset: 0 })
    this.rowTouch = { id, startX: touch.pageX, startY: touch.pageY, initial: this.data.rowSwipeId === id ? -132 : 0, axis: '' }
  },
  rowSwipeMove(e) {
    const cur = this.rowTouch
    const touch = e.touches?.[0]
    if (!cur || !touch || e.currentTarget.dataset.id !== cur.id) return
    const dx = touch.pageX - cur.startX
    const dy = touch.pageY - cur.startY
    // 先判定手势轴向，纵向滚动不触发左滑
    if (!cur.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8)
      cur.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y'
    if (cur.axis !== 'x') return
    const offset = Math.max(-132, Math.min(0, cur.initial + dx))
    this.setData({ rowSwipeId: cur.id, rowSwipeOffset: offset })
  },
  rowSwipeEnd() {
    const cur = this.rowTouch
    if (!cur) return
    this.rowTouch = null
    if (cur.axis !== 'x') return
    // 滑过一半吸附展开，否则弹回
    if (this.data.rowSwipeOffset < -66) this.setData({ rowSwipeOffset: -132 })
    else this.setData({ rowSwipeId: '', rowSwipeOffset: 0 })
  },
  closeRowSwipe() {
    this.rowTouch = null
    if (this.data.rowSwipeId) this.setData({ rowSwipeId: '', rowSwipeOffset: 0 })
  },
  editRow(e) {
    this.closeRowSwipe()
    wx.navigateTo({ url: '/pages/task/index?id=' + e.currentTarget.dataset.id + '&edit=1' })
  },
  removeRow(e) {
    this.closeRowSwipe()
    const id = e.currentTarget.dataset.id
    const { p, t } = d.locate(id)
    // 双保险：只允许删除未完成的待办，已完成条目请到详情页处理
    if (!p || !t || t.done || !d.editable(p, t)) return
    d.ask(this, '删除待办？', '「' + t.title + '」和它的步骤将一起移除。', '删除', async () => {
      try {
        await d.mutate('removeTask', { planId: p.id, taskId: id, rev: p.rev })
        d.toast('已删除')
      } catch (err) {
        d.toast(err.message)
      }
      this.draw()
    })
  },
}
