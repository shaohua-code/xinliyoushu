const d = require('../../lib/data')
const { dateMentions } = require('../../lib/planner')
const notify = require('../../lib/notify')
const voice = require('../../lib/voice')
const maxPromptLength = 600
const dateStamp = (day) => /^\d{4}-\d\d-\d\d$/.test(day) ? new Date(day + 'T00:00:00').getTime() : NaN
Page({
  ...d.dialog,
  data: {
    loading: true,
    error: '',
    ...d.defaultColors,
    text: '',
    voiceAvailable: false,
    voiceState: '',
    answer: '',
    covers: ['camp', 'trip', 'party', 'school'],
    examples: [
      '想和朋友去湖边露营',
      '周六带爸妈去杭州，预算 1000 元',
      '下周日给妈妈过生日，8 人聚餐',
      '明天孩子春游，今晚准备午饭',
    ],
    draft: null,
    revision: '',
    expanded: {},
    openSwipe: -1,
    swipeOffset: 0,
    openSelect: '',
    openSelectLabel: '',
    activeOptions: [],
    customFields: {},
    showEvents: true,
    durations: Array.from({ length: 30 }, (_, i) => ({
      label: i === 0 ? '1 天 · 当天往返' : (i + 1) + ' 天 ' + i + ' 晚',
      value: String(i + 1),
    })),
  },
  onLoad(o) {
    this.id = o.id || ''
    this.seed = this.data.examples[Number(o.example)] || ''
    this.setData({ openingDraft: !!this.id })
  },
  onShow() {
    this.visible = true
    this.stopWatchingJobs?.()
    this.stopWatchingJobs = d.onJobsChanged(() => this.draw())
    return this.loadDraft()
  },
  async loadDraft() {
    if (this.loading) return
    this.loading = true
    if (this.data.error) this.setData({ loading: true, error: '' })
    try {
      await d.ready()
    } catch (err) {
      if (this.visible) this.setData({ loading: false, error: err.message })
      return
    } finally {
      this.loading = false
    }
    if (!this.visible) return
    if (this.id && !d.getJob(this.id)) this.id = ''
    const job = d.getJob(this.id)
    if (job?.disconnected) void d.followConversation(job, job.pendingTurn)
    this.setData(
      Object.assign(d.palette(), {
        error: '',
        today: d.day(),
        text: this.seed || d.db.inputs[d.me()] || '',
        dates: [
          { day: d.day(), text: '今天' },
          { day: d.day(1), text: '明天' },
          new Date().getDay() === 5
            ? { day: d.day(2), text: '后天' }
            : { day: d.day((6 - new Date().getDay() + 7) % 7 || 7), text: '周六' },
        ],
      }),
    )
    this.seed = ''
    this.draw()
    if (this.data.loading) this.setData({ loading: false })
    if (!this.id) void this.checkVoice()
  },
  onHide() {
    this.visible = false
    this.cancelVoice()
    clearInterval(this.clock)
    this.clock = null
    this.stopWatchingJobs?.()
  },
  onUnload() {
    this.onHide()
  },
  draw() {
    const j = d.getJob(this.id)
    if (j?.status === '整理中' && j.conversationId) {
      if (!this.clock) {
        const tick = () => {
          const seconds = Math.max(0, Math.floor((Date.now() - (j.startedAt || Date.now())) / 1000))
          this.setData({ elapsed: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') })
        }
        tick()
        this.clock = setInterval(tick, 1000)
      }
    } else {
      clearInterval(this.clock)
      this.clock = null
    }
    if (!j) return this.setData({ job: null, hasActions: false, recent: d.jobs().slice(0, 3).map(({ id, text, title, status }) =>
      ({ id, title: title || text, status })) })
    if (this.data.job?.id === j.id && this.data.job.status === '整理中' && j.status === '整理中') {
      this.setData({ 'job.preview': j.preview || null, 'job.events': j.events || [],
        latestEvent: j.events?.[j.events.length - 1] || null })
      return
    }
    const options = {
      camp: ['当天往返', '过夜露营'],
      trip: ['自驾', '公共交通'],
      party: ['在家做饭', '外出聚餐'],
    }
    const picked = (j.rows || []).filter((r) => r.picked)
    // 发给 AI 的草稿原文只供模型使用，不在对话记录里显示
    const messages = (Array.isArray(j.messages) ? j.messages : []).filter((message) => !message.internal)
    // 草稿被重新生成后行下标会变化，此时收起所有已展开的待办
    const rowsChanged = this.rows !== j.rows
    this.rows = j.rows
    const waitingForAnswer = j.status === '等你回答'
    const lastMessage = messages[messages.length - 1]
    const todayParts = d.day().split('-').map(Number)
    const calendarMin = new Date(todayParts[0], todayParts[1] - 1, todayParts[2]).getTime()
    // 等待回答的那条消息由表单展示，不在对话记录里重复显示
    const history = waitingForAnswer ? messages.slice(0, -1) : messages
    const conversationStage = j.status === '确认草稿' ? 2 : 1
    const questionNumber = messages.filter((message) => message.role === 'assistant').length
    const shouldScroll = !!lastMessage && (this.data.job?.id !== j.id || this.data.job?.status !== j.status ||
      this.data.job?.messages?.length !== messages.length)
    const form = waitingForAnswer ? j.form : null
    const sameTurn = this.data.job?.id === j.id && this.data.job.status === j.status && this.data.job.turnId === j.turnId
    const customFields = {}
    for (const field of form?.fields || []) {
      if (j.values?.[field.key] && !field.options?.includes(j.values[field.key])) customFields[field.key] = true
    }
    const rows = (j.rows || []).map((task, index) => ({
      ...task, group: j.rows[index - 1]?.day === task.day ? '' : d.dateLabel(task.day),
    }))
    this.setData({
      hasActions: waitingForAnswer || j.status === '确认草稿' ||
        (!j.conversationId && (j.status === '整理中' || j.status === '等你补充')),
      job: {
        ...j,
        rows,
        messages: messages.map((message, id) => ({ ...message, id })),
      },
      showEvents: sameTurn ? this.data.showEvents : j.status === '整理中',
      latestEvent: j.events?.[j.events.length - 1] || null,
      openSelect: sameTurn ? this.data.openSelect : '',
      customFields: sameTurn ? this.data.customFields : customFields,
      conversationMessages: history.map((message, id) => ({ ...message, id })),
      // 表单字段由 AI 按需要补充的信息决定，页面按控件类型逐个渲染
      formTitle: form?.title || '',
      formFields: (form?.fields || []).map((field) => ({
        ...field,
        options: (field.options || []).map((option) => ({ label: option, value: option })),
      })),
      values: j.values || {},
      calendarMin,
      calendarMax: new Date(todayParts[0] + 5, 11, 31).getTime(),
      calendarField: sameTurn ? this.data.calendarField : null,
      durationField: sameTurn ? this.data.durationField : null,
      questionNumber,
      conversationStage,
      note: j.extraNote || '',
      revision: j.revision || '',
      preparation: d.preparation(picked, j.date),
      modes: options[j.kind] || [],
      count: picked.length,
      expanded: rowsChanged ? {} : this.data.expanded,
    }, () => {
      if (shouldScroll && this.visible) {
        const selector = j.status === '确认草稿' ? '#draft-start' : waitingForAnswer ? '#answer-start' : '#conversation-end'
        wx.pageScrollTo({ selector, offsetTop: -12, duration: 180 })
      }
    })
  },
  resume(e) {
    d.go('ai', e.currentTarget.dataset.id)
  },
  toggleEvents() {
    this.setData({ showEvents: !this.data.showEvents })
  },
  // 打开某个选择字段的底部选项面板，并记录该字段的选项和标题
  toggleSelect(e) {
    const key = e.currentTarget.dataset.key
    if (this.data.openSelect === key) return this.closeSelect()
    const field = this.data.formFields.find((f) => f.key === key)
    wx.hideKeyboard?.()
    this.setData({ openSelect: key, activeOptions: field?.options || [], openSelectLabel: field?.label || '选择' })
  },
  closeSelect() {
    this.setData({ openSelect: '' })
  },
  // 点遮罩或取消关闭底部面板时统一收起所有弹层
  onSheetVisible(e) {
    if (e.detail.visible) return
    this.setData({ openSelect: '', durationField: null })
  },
  customField(e) {
    const key = e.currentTarget.dataset.key
    if (!this.data.customFields[key]) this.setField(key, '')
    this.setData({ openSelect: '', ['customFields.' + key]: true })
  },
  // 打开某个天数字段的底部滚轮面板
  openDuration(e) {
    const key = e.currentTarget.dataset.key
    if (this.data.durationField === key) return this.closeDuration()
    wx.hideKeyboard?.()
    this.setData({
      calendarField: null,
      durationField: key,
      chosenDays: [this.data.values[key] || '1'],
    })
  },
  closeDuration() {
    this.setData({ durationField: null })
  },
  setDuration(e) {
    const key = this.data.durationField
    const value = e.detail.value[0]
    if (!key || !this.data.durations.some((option) => option.value === value)) return
    this.setField(key, value)
    this.closeDuration()
  },
  example(e) {
    this.cancelVoice()
    this.setData({ text: this.data.examples[e.currentTarget.dataset.i] })
    this.remember()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  remember() {
    d.db.inputs[d.me()] = this.data.text
    d.save()
  },
  async checkVoice() {
    if (!voice.supported()) return
    try {
      const result = await d.call('voiceStatus')
      if (this.visible && !this.id) this.setData({ voiceAvailable: !!result.available })
    } catch {
      // If the server has no speech endpoint, typing is still available.
    }
  },
  async toggleVoice() {
    if (this.voiceSession && this.data.voiceState === 'recording') {
      this.setData({ voiceState: 'transcribing' })
      this.voiceSession.recording.stop()
      return
    }
    if (!this.visible || this.id || this.voiceSession || !this.data.voiceAvailable) return
    if (this.data.text.trimEnd().length >= maxPromptLength)
      return d.toast('输入已满，请先删减一些文字')

    const session = {}
    this.voiceSession = session
    this.setData({ voiceState: 'preparing' })
    wx.hideKeyboard?.()
    try {
      await voice.privacyConsent()
    } catch {
      if (this.voiceSession === session) {
        this.cancelVoice()
        d.toast('同意隐私指引后才可录音')
      }
      return
    }
    if (this.voiceSession !== session) return
    try {
      await voice.authorizeMicrophone()
    } catch {
      if (this.voiceSession === session) {
        this.cancelVoice()
        wx.showModal({
          title: '需要麦克风权限',
          content: '请在小程序设置中允许使用麦克风，也可以继续用文字输入。',
          confirmText: '去设置',
          success: result => { if (result.confirm) wx.openSetting() },
        })
      }
      return
    }
    if (this.voiceSession !== session) return
    let filePath
    try {
      session.recording = voice.record(() => {
        if (this.voiceSession === session) this.setData({ voiceState: 'recording' })
      })
      const file = await session.recording.result
      session.recording = null
      filePath = file.tempFilePath
      if (this.voiceSession !== session) return
      if (!filePath || file.duration < 450) throw Error('录音太短，请再说一次')
      this.setData({ voiceState: 'transcribing' })
      const audio = await voice.readRecording(filePath)
      if (this.voiceSession !== session) return
      const { text } = await d.call('transcribeSpeech', { audio })
      if (this.voiceSession !== session) return
      if (!text) throw Error('没听清，请再说一次')
      const prefix = this.data.text.trimEnd()
      const combined = prefix ? prefix + '\n' + text : text
      const clipped = combined.slice(0, maxPromptLength).replace(/[\uD800-\uDBFF]$/, '')
      this.setData({ text: clipped })
      this.remember()
      if (combined.length > maxPromptLength) d.toast('已填入前 600 字，请检查')
    } catch (error) {
      if (this.voiceSession === session) d.toast(error.message || '语音输入失败，请重试')
    } finally {
      voice.removeRecording(filePath)
      if (this.voiceSession === session) this.cancelVoice()
    }
  },
  cancelVoice() {
    const session = this.voiceSession
    if (!session) return
    this.voiceSession = null
    session.recording?.cancel()
    this.setData({ voiceState: '' })
  },
  input(e) {
    const k = e.currentTarget.dataset.key,
      v = e.detail.value
    if (k === 'text') {
      this.setData({ text: v })
      this.remember()
      return
    }
    if (k.indexOf('draft.') === 0) return this.setData({ [k]: v })
    if (k === 'revision' || k === 'note') {
      const job = d.getJob(this.id)
      if (job) job[k === 'note' ? 'extraNote' : k] = v
      d.save()
      return this.setData({ [k]: v })
    }
    if (k.indexOf('values.') === 0) return this.setField(k.slice(7), v)
    const job = d.getJob(this.id)
    if (!job) return
    job[k] = v
    this.setData({ ['job.' + k]: v })
    d.save()
  },
  // 保存表单里某个字段的回答；回答跟着草稿保存，重新打开页面后还在
  setField(key, value) {
    const job = d.getJob(this.id)
    if (job) job.values[key] = value
    this.setData({ ['values.' + key]: value })
    d.save()
  },
  // 点选某个字段的推荐选项，再次点击已选中的选项表示取消
  chooseField(e) {
    const { key, value } = e.currentTarget.dataset
    this.setField(key, this.data.values[key] === value ? '' : value)
    this.setData({ openSelect: '', ['customFields.' + key]: false })
  },
  // 自己输入的字段
  fieldInput(e) {
    this.setField(e.currentTarget.dataset.key, e.detail.value)
  },
  choose(e) {
    const { k, v } = e.currentTarget.dataset
    d.getJob(this.id)[k] = v
    d.save()
    this.draw()
  },
  start() {
    if (this.id || this.voiceSession) return
    const text = this.data.text.trim()
    if (!text || text.length > maxPromptLength) return d.toast('请输入 1 至 600 字的描述')
    const { job, done } = d.addConversation(text)
    this.id = job.id
    this.draw()
    return done
  },
  reply() {
    const job = d.getJob(this.id)
    if (job) return d.replyConversation(job, this.data.note)
  },
  // 为某个日期字段打开日历；返回日期不能早于已选的出发日期
  openCalendar(e) {
    const key = e.currentTarget.dataset.key
    if (this.data.calendarField === key) return this.closeCalendar()
    const { values, calendarMin, calendarMax } = this.data
    const today = d.day()
    // 快捷选项也算已选日期，例如「明天」。
    const asStamp = (value) => dateStamp(dateMentions(value || '', today)[0]?.day)
    const departure = key === 'endDate' ? asStamp(values.startDate) : NaN
    const floor = Number.isFinite(departure) ? Math.max(calendarMin, departure) : calendarMin
    const selected = asStamp(values[key])
    wx.hideKeyboard?.()
    this.setData({
      calendarField: key,
      durationField: null,
      calendarFloor: floor,
      calendarValue: Math.min(Math.max(floor, selected || floor), calendarMax),
    })
  },
  closeCalendar() {
    this.setData({ calendarField: null })
  },
  calendarAnswer(e) {
    const { calendarField, calendarFloor, calendarMax } = this.data
    const value = e.detail.value
    const timestamp = Array.isArray(value) ? value[0] : value
    if (!calendarField || !Number.isFinite(timestamp) ||
        timestamp < calendarFloor || timestamp > calendarMax) return
    const picked = new Date(timestamp)
    this.closeCalendar()
    this.setData({ ['customFields.' + calendarField]: true })
    this.setField(calendarField, [picked.getFullYear(), String(picked.getMonth() + 1).padStart(2, '0'),
      String(picked.getDate()).padStart(2, '0')].join('-'))
  },
  answerPicker(e) {
    this.setField(e.currentTarget.dataset.key, e.detail.value)
  },
  restart() {
    const job = d.getJob(this.id)
    if (!job || this.saving) return
    d.ask(this, '重新开始对话？', '原来的描述会保留，你可以改好后再次发送。', '重新开始', () => {
      d.drop(job.id)
      this.id = ''
      this.setData({ job: null, draft: null, text: job.text, openingDraft: false })
      this.draw()
      this.remember()
      if (!this.data.voiceAvailable) void this.checkVoice()
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    })
  },
  confirm() {
    const j = d.getJob(this.id)
    if (!j) return
    if (j.conversationId) return d.retryConversation(j)
    if (j.count && !/^[1-9]\d{0,3}$/.test(j.count)) return d.toast('人数需为正整数')
    if (j.budget && !/^\d{1,8}(\.\d{1,2})?$/.test(j.budget)) return d.toast('请检查预算金额')
    return d.generate(j)
  },
  adjust() {
    const j = d.getJob(this.id)
    j.status = '等你补充'
    d.save()
    this.draw()
  },
  pick(e) {
    d.getJob(this.id).rows[e.currentTarget.dataset.i].picked = e.detail.checked
    d.save()
    this.draw()
  },
  edit(e) {
    this.closeDraftSwipe()
    const index = +e.currentTarget.dataset.i,
      t = d.getJob(this.id).rows[index]
    this.setData({
      draft: {
        index,
        title: t.title,
        day: t.day,
        time: t.time,
        owner: t.owner === d.me() ? t.owner : -1,
        note: t.note,
        steps: t.steps.map((s) => s.text).join('\n'),
      },
    })
  },
  cancel() {
    this.setData({ draft: null })
  },
  save() {
    const s = this.data.draft,
      t = d.getJob(this.id).rows[s.index]
    if (!s.title.trim()) return d.toast('请填写待办名称')
    if (s.title.trim().length > 100) return d.toast('待办名称最多 100 字')
    const steps = s.steps.split('\n').map((text) => text.trim()).filter(Boolean)
    if (steps.length > 50 || steps.some((text) => text.length > 280))
      return d.toast('最多 50 步，每步最多 280 字')
    Object.assign(t, {
      title: s.title.trim(),
      day: s.day,
      time: s.time,
      owner: s.owner,
      note: s.note.trim(),
      steps: steps.map((text) => ({ text, done: false })),
    })
    const job = d.getJob(this.id)
    job.rows.sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time))
    this.setData({ expanded: {} })
    d.save()
    this.cancel()
    this.draw()
  },
  chooseDraftOwner(e) {
    this.setData({ 'draft.owner': e.currentTarget.dataset.mine === 'yes' ? d.me() : -1 })
  },
  revise() {
    d.ask(this, '调整安排？', '确认后将重新生成待办，替换现有草稿。', '调整', () => this.adjust())
  },
  toggleRow(e) {
    // 展开或收起一行待办的步骤和备注；滑开的行先收回
    if (this.data.openSwipe !== -1) return this.closeDraftSwipe()
    const i = e.currentTarget.dataset.i
    this.setData({ ['expanded.' + i]: !this.data.expanded[i] })
  },
  // 草稿待办左滑手势：露出编辑 / 删除按钮
  draftSwipeStart(e) {
    const i = +e.currentTarget.dataset.i
    const touch = e.touches?.[0]
    if (!touch || Number.isNaN(i)) return
    if (this.data.openSwipe !== i && this.data.openSwipe !== -1) this.setData({ openSwipe: -1, swipeOffset: 0 })
    this.rowTouch = { i, startX: touch.pageX, startY: touch.pageY, initial: this.data.openSwipe === i ? -132 : 0, axis: '' }
  },
  draftSwipeMove(e) {
    const cur = this.rowTouch
    const touch = e.touches?.[0]
    if (!cur || !touch || +e.currentTarget.dataset.i !== cur.i) return
    const dx = touch.pageX - cur.startX
    const dy = touch.pageY - cur.startY
    if (!cur.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8)
      cur.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y'
    if (cur.axis !== 'x') return
    const offset = Math.max(-132, Math.min(0, cur.initial + dx))
    this.setData({ openSwipe: cur.i, swipeOffset: offset })
  },
  draftSwipeEnd() {
    const cur = this.rowTouch
    if (!cur) return
    this.rowTouch = null
    if (cur.axis !== 'x') return
    // 滑过一半吸附展开，否则收回
    if (this.data.swipeOffset < -66) this.setData({ swipeOffset: -132 })
    else this.setData({ openSwipe: -1, swipeOffset: 0 })
  },
  closeDraftSwipe() {
    this.rowTouch = null
    if (this.data.openSwipe !== -1) this.setData({ openSwipe: -1, swipeOffset: 0 })
  },
  removeTask(e) {
    const i = +e.currentTarget.dataset.i
    const j = d.getJob(this.id)
    const t = j?.rows?.[i]
    this.closeDraftSwipe()
    if (!t) return
    d.ask(this, '删除这条待办？', '「' + (t.title || '').slice(0, 20) + '」将从草稿中移除。', '删除', () => {
      j.rows.splice(i, 1)
      d.save()
      this.setData({ expanded: {} })
      this.draw()
    })
  },
  requestRevision() {
    // 把修改意见交给 AI，在当前草稿的基础上重新生成
    const j = d.getJob(this.id)
    const text = this.data.revision.trim()
    if (!j || !text) return
    j.revision = ''
    this.setData({ revision: '' })
    return d.reviseConversation(j, text)
  },
  backToDraft() {
    // 调整失败时放弃这次修改，回到调整前的草稿
    const j = d.getJob(this.id)
    if (!j || !j.rows) return
    j.status = '确认草稿'
    d.save()
    this.draw()
  },
  async publish() {
    if (this.saving) return
    const j = d.getJob(this.id)
    if (j?.status !== '确认草稿' || !j.title.trim() || !this.data.count) return d.toast('请填写计划名并选择待办')
    const subscription = notify.request()
    this.saving = true
    this.setData({ publishing: true })
    try {
      const plan = await d.publish(j)
      void notify.grant(subscription)
      wx.redirectTo({ url: '/pages/plan/index?id=' + plan.id })
    } catch (err) {
      d.toast(err.message)
    } finally {
      this.saving = false
      this.setData({ publishing: false })
    }
  },
  home() {
    d.home('plans')
  },
  drop() {
    d.ask(this, '取消拆解？', '这份草稿将被移除。', '移除', () => {
      d.drop(this.id)
      d.home()
    })
  },
})
