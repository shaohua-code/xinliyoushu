'use strict'

const { dateMentions } = require('../../miniprogram/lib/planner')
const { OutputError } = require('./model-client')

const planningGuide = [
  '先判断用户真正想做什么，尤其注意同一句话可能有多种意思。用自然的中文提问。仅输出 form 或 draft，不写过程说明。',
  '用户只说想吃鸡时先问想吃什么（炸鸡、烤鸡、黄焖鸡、白切鸡，也可自填）及打算自己做、点外卖还是到店。按选择继续问份量、忌口、用餐时间或商圈，不给点外卖的人列菜谱。',
  '出游缺信息时优先问 destination、startDate、days（control 为 duration，用滚轮选天数）、people、总预算 budget、出发地或玩法。人数与金额用 number，允许让你估算。日期用日历，具体钟点用 time。已经说明明天去深圳就不再问日期和城市，给深圳适用的玩法选项。短选项用 options，推荐地点等长列表用 select，所有选项允许自填。',
  '婚礼先确认婚期或未定、所在城市、宴请人数或规模、总预算、仪式类型、可帮忙的人，允许回答待定；只领证就不安排婚宴。其他领域也按实际缺口追问，别套用旅游表单。不要把示例当成用户的情况。',
  '如能联网，涉及开放日、预约、酒店、交通、当地场地或政策等时效信息时，先用 web_search 核实，优先官网，简化搜索词，不带姓名、电话、私密内容。未查到的信息明确标为估算或待核实。稳定知识和单纯提问无需搜索。',
  '多日出游按地理顺序排路线，各天有独立行程，写清起点、交通、时长、吃饭地点、游玩理由、雨天替代及准备清单。过夜给交通便利的片区和具体酒店候选、每晚估价及核验方式；当天往返不安排酒店。预算区分总额、人均和计价单位，核算人数、住宿晚数，超预算时给替代。',
  '婚宴倒排节点，按双方名单估算到场人数、桌数与机动席，注明假设；拆开采购数量、布置区域与动线、供应商、彩排、当日交接和收尾。多人协作在待办中加 "assignee":"建议负责的角色或已知昵称"，按能力和时间分工，不捏造真实姓名，不能声称已分派。',
  'draft 加 "summary":"简洁攻略"，用一至三行向用户讲清推荐理由、关键取舍和分项费用合计，最多 360 字。每项必须有步骤和备注，步骤必须是独立可勾选的动作。避免重复标题或用空泛任务凑数。输出顺序为 type、trip（如有）、draft，draft 先给标题和概要，再逐条输出 tasks。',
].join('\n')

// 极短描述的首轮兜底。已有具体约束时交给模型按上下文选字段。
function starter(text, today) {
  const idea = text.replace(/[，。！？、\s]/g, '')
  const people = { key: 'people', label: '一共几个人？', control: 'number', options: ['1', '2', '4'] }
  const budget = { key: 'budget', label: '总预算多少元？', control: 'number', placeholder: '留空帮你估算', optional: true }
  if (/^(?:我)?(?:想|要|想要)?(?:去)?吃鸡$/.test(idea)) return {
    type: 'form', title: '想怎么吃鸡？', fields: [
      { key: 'dish', label: '喜欢哪种做法？', control: 'options', options: ['炸鸡', '烤鸡', '黄焖鸡', '白切鸡'] },
      { key: 'mode', label: '准备怎么吃？', control: 'options', options: ['自己做', '点外卖', '到店吃'] },
      people,
    ],
  }
  if (/^(?:我们?)?(?:想|要|准备|打算)?(?:结婚|办婚礼|筹备婚礼)了?$/.test(idea)) return {
    type: 'form', title: '先定下婚礼的大方向', fields: [
      { key: 'style', label: '想怎样办？', control: 'select', options: ['酒店婚宴', '户外婚礼', '家宴', '只领证'] },
      { key: 'eventDate', label: '婚期定在哪天？', control: 'date', options: ['还没定'] },
      { key: 'city', label: '准备在哪座城市办？', control: 'input' },
      { key: 'guests', label: '预计请多少人？', control: 'options', options: ['30 人以内', '约 80 人', '约 150 人', '先帮我估算'] },
      budget,
      { key: 'helpers', label: '谁可以一起筹备？', control: 'input', placeholder: '例如双方父母、伴郎、伴娘', optional: true },
    ],
  }
  const date = dateMentions(idea, today)[0]
  const travel = idea.replace(date?.token || '', '').match(/^(?:我们?)?(?:想|要|想要|打算|准备)?(?:出去玩|旅行|旅游|去(.{2,8})玩)$/)
  if (!travel) return null
  const fields = []
  if (!travel[1]) fields.push({ key: 'destination', label: '想去哪里玩？', control: 'select', options: ['湖南衡山', '深圳', '杭州西湖', '厦门鼓浪屿', '成都'] })
  if (!date) fields.push({ key: 'startDate', label: '哪天出发？', control: 'date', options: ['明天', '周六'] })
  fields.push({ key: 'days', label: '打算玩几天？', control: 'duration' }, people, budget)
  if (fields.length < 6) fields.push({ key: 'origin', label: '从哪里出发？', control: 'input', placeholder: '所在城市、车站或酒店' })
  if (fields.length < 6) fields.push({ key: 'preference', label: '更喜欢哪种玩法？', control: 'select',
    options: travel[1] === '深圳' ? ['深圳湾看海', '南头古城与美食', '华侨城亲子游', '福田展馆与夜景'] : ['自然风景', '人文古迹', '美食探店', '轻松亲子游'], optional: true })
  return { type: 'form', title: '安排' + (travel[1] || '这次') + '行程', fields,
    known: { destination: travel[1], startDate: date?.day } }
}

// 流中只预览已完整输出的公开字段，不展示半截 JSON、推理或工具参数。
function preview(text) {
  const titles = []
  const tasks = /"tasks"\s*:\s*\[/.exec(text)
  const source = tasks ? text.slice(tasks.index) : text
  const field = tasks ? /"title"\s*:\s*("(?:[^"\\]|\\.)*")/g : /"label"\s*:\s*("(?:[^"\\]|\\.)*")/g
  for (const match of source.matchAll(field)) {
    try {
      titles.push(JSON.parse(match[1]).slice(0, 100))
    } catch { break }
    if (titles.length === 30) break
  }
  const summary = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1]
  let overview = ''
  if (summary) {
    try { overview = JSON.parse('"' + summary + '"').slice(0, 360) } catch {}
  }
  // count 与 items 全量下发，直播预览完整展示已拟好的每一条
  return { kind: tasks ? 'tasks' : 'form', count: titles.length, items: titles, overview }
}

function checkDetails(draft, conversation) {
  const request = conversation.messages[0].content
  if (conversation.draft || /只要一|只列一|只需一|仅一/.test(request)) return
  const complex = draft.kind === 'trip' || /婚礼|结婚|婚宴|旅行|旅游|出去玩|去.+玩/.test(request)
  const minimum = complex ? 5 : 2
  const unique = new Set(draft.tasks.map((task) => task.day + task.title))
  if (unique.size < minimum || draft.tasks.some((task) => task.steps.length < 2 || !task.note))
    throw new OutputError('请按实际情况拆成至少 ' + minimum + ' 项不同待办，每项要有 2 个以上执行步骤和具体备注')
  const { startDate, days } = conversation.fields
  if (draft.kind === 'trip' && /^\d{4}-\d\d-\d\d$/.test(startDate) && Number.isFinite(Date.parse(startDate)) &&
      Number(days) > 1 && Number(days) <= 30) {
    const scheduled = new Set(draft.tasks.map((task) => task.day))
    for (let i = 0; i < Number(days); i++) {
      const day = new Date(Date.parse(startDate) + i * 86400000).toISOString().slice(0, 10)
      if (!scheduled.has(day)) throw new OutputError('请补齐 ' + day + ' 的具体行程')
    }
  }
}

module.exports = { planningGuide, starter, preview, checkDetails }
