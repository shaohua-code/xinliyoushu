'use strict'

const { date, fields, kinds, Notice } = require('../services/plan-service')
const { suggestPlan } = require('../../miniprogram/lib/planner')
const { complete, configureModel, ModelError, OutputError } = require('./model-client')

const instructions = [
  '将用户的安排拆成可执行的中文计划，只输出一个 JSON 对象。',
  '格式为 {"title":"计划名","kind":"other","day":"2027-01-15","tasks":[{"title":"待办名","day":"2027-01-14","time":"","steps":["执行步骤"],"note":""}]}。',
  '计划名最多 60 字，待办名最多 100 字，备注最多 1200 字。分类只能用 ' + kinds.join('、') + '。',
  '按时间顺序列出 1 至 30 项有实际用途的待办。每项列出简短具体的步骤，每个步骤最多 280 字，合计不超过 900 字。没有拆解必要时可用空数组。',
  '计划日期必须等于 planDay。待办日期使用 YYYY-MM-DD，且不得早于 today；时间用 24 小时制 HH:MM，没有明确时间时填空字符串。',
  '以用户原文为任务需求，已补充的人数、预算和安排优先。费用、开放时间等未核实信息应写成待确认事项。',
].join('\n')

function readInput(input) {
  if (typeof input?.text !== 'string' || !input.text.trim() || input.text.length > 600)
    throw new Notice('请输入 1 至 600 字的计划描述')
  const today = date(input.today)
  const planDay = date(input.planDay)
  if (planDay < today) throw new Notice('请选择今天或以后的计划日期')
  const { count = '', budget = '', mode = '' } = input
  if (typeof count !== 'string' || (count && !/^[1-9]\d{0,3}$/.test(count)))
    throw new Notice('人数需为 1 至 9999 的整数')
  if (typeof budget !== 'string' || (budget && !/^\d{1,8}(\.\d{1,2})?$/.test(budget)))
    throw new Notice('请检查预算金额')
  if (typeof mode !== 'string' || mode.length > 30) throw new Notice('请检查安排选项')
  return { text: input.text.trim(), today, planDay, count, budget, mode }
}

function readDraft(draft, { today, planDay }) {
  if (typeof draft?.title !== 'string' || !draft.title.trim() || draft.title.trim().length > 60 ||
      !kinds.includes(draft.kind) || draft.day !== planDay ||
      !Array.isArray(draft.tasks) || draft.tasks.length < 1)
    throw new OutputError('生成的计划缺少必要信息或日期不符，请重新生成')
  let tasks
  try {
    // 超过 30 项时只保留前 30 项，不让整份草稿失败
    tasks = draft.tasks.slice(0, 30).map((item) => {
      if (!item || typeof item.note !== 'string') throw new Notice()
      const task = fields(item)
      const role = typeof item.assignee === 'string' ? item.assignee.trim().slice(0, 20) : ''
      if (role && !task.title.startsWith(role + '：')) {
        task.title = (role + '：' + task.title).slice(0, 100)
      }
      const steps = task.steps.map((step) => step.text)
      if (steps.some((step) => /[\r\n]/.test(step)) || steps.join('\n').length > 900)
        throw new Notice()
      // 准备事项被排到今天之前时改为今天，和规则生成的做法一致
      return { ...task, day: task.day < today ? today : task.day, steps }
    })
  } catch (error) {
    if (!(error instanceof Notice)) throw error
    throw new OutputError('生成的待办有无效的日期、时间或步骤，请重新生成')
  }
  tasks.sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time))
  const summary = typeof draft.summary === 'string' ? draft.summary.trim().slice(0, 360) : ''
  return { title: draft.title.trim(), kind: draft.kind, day: planDay, tasks, ...(summary && { summary }) }
}

function draftFromRules(input) {
  let { text, today, planDay, count, budget, mode } = input
  if (mode === '当天往返') text = text.replace(/过夜|两天|一夜|留宿|住一晚/g, '')
  if (mode === '公共交通') text = text.replace(/自驾|开车/g, '乘车')
  if (mode === '外出聚餐') text = text.replace(/在家|家里|家宴|下厨|一桌菜|做菜|年夜饭/g, '聚餐')
  const result = suggestPlan([text, mode].filter(Boolean).join('，'), today, { day: planDay, count, budget })
  // Free-form inputs may become task titles in the rule planner.
  result.tasks = result.tasks.slice(0, 30).map((item) => ({
    ...item,
    title: item.title.slice(0, 100),
    day: item.day < today ? today : item.day,
    steps: item.steps.map((step) => step.slice(0, 280)),
  }))
  return result
}

function createPlanGenerator(env = process.env, fetchImpl = fetch) {
  const config = configureModel(env)
  const running = new Set()
  return async (userId, raw, timeout) => {
    const input = readInput(raw)
    if (!config) return { source: 'rules', ...readDraft(draftFromRules(input), input) }
    if (running.has(userId)) throw new ModelError('已有计划正在生成，请稍后重试', 429)
    running.add(userId)
    try {
      const draft = await complete(config, [
        { role: 'system', content: instructions },
        { role: 'user', content: JSON.stringify(input) },
      ], fetchImpl, timeout)
      return { source: 'model', ...readDraft(draft, input) }
    } finally {
      running.delete(userId)
    }
  }
}

module.exports = { createPlanGenerator, readDraft, draftFromRules }
