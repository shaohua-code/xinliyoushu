function planHints(text, base) {
  return suggestPlan(text, base, { hintsOnly: true })
}
// 找出文本里出现的每个日期说法并换算成具体日期；后端把结果告知模型，避免模型自己推算周几
function dateMentions(text, base) {
  return suggestPlan(text, base, { dates: true })
}
// 返回「星期X」，让模型知道 today 是周几
function weekdayLabel(day) {
  return '星期' + '一二三四五六日'[(new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7]
}
function suggestPlan(text, base, opts = {}) {
  // Deterministic planning used by the backend when no model is configured.
  const iso = (date) => date.toISOString().slice(0, 10)
  const valid = (day) =>
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day + 'T12:00:00Z')) &&
    iso(new Date(day + 'T12:00:00Z')) === day
  if (!valid(base)) {
    const now = new Date()
    base = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-')
  }
  const source = String(text || '')
    .slice(0, 2500)
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
    .replace(/[ \t]+/g, ' ')
  const plus = (date, n) => {
    if (!Number.isInteger(n) || Math.abs(n) > 36525) return date
    const result = new Date(Date.parse(date + 'T12:00:00Z') + n * 86400000)
    return result.getUTCFullYear() > 9999 || result.getUTCFullYear() < 1000 ? date : iso(result)
  }
  const weekday = (date) => (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7
  const dateRx =
    /(?:(?:\d{4}[年./-])?\d{1,2}月\d{1,2}[号日]?|(?:\d{4}[./-])?\d{1,2}[./-]\d{1,2}(?:日|号)?(?!\d|元|万|人|位|千|块|点|时|分|小|天)|\d{1,5}天后)|(?:本|这|下下|下)?(?:周|星期|礼拜)[一二三四五六天日末]|今天|今晚|今早|明天|明晚|明早|大后天|后天|后晚/
  function parseDate(s, fallback, relativeTo) {
    const token = (s.match(dateRx) || [])[0]
    if (!token) return fallback
    const numeric = token.match(/^(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})/)
    if (numeric) {
      let yr = +(numeric[1] || base.slice(0, 4))
      const month = +numeric[2],
        d = +numeric[3]
      for (let i = 0; i < 5 && yr <= 9999; i++, yr++) {
        const dt = new Date(Date.UTC(yr, month - 1, d, 12))
        if (dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== d || dt.getUTCFullYear() !== yr) {
          if (numeric[1]) break
          continue
        }
        const result = iso(dt)
        if (result >= base) return result
        if (numeric[1]) return fallback
      }
      return fallback
    }
    if (/周|星期|礼拜/.test(token)) {
      const index = '一二三四五六日'.indexOf(token.slice(-1).replace('天', '日').replace('末', '六'))
      if (relativeTo && !/^(本|下|这)/.test(token))
        return plus(relativeTo, -((weekday(relativeTo) - index + 7) % 7))
      let delta = index - weekday(base)
      if (token.startsWith('下下')) delta += 14
      else if (token.startsWith('下')) delta += 7
      else if (token.endsWith('末') && weekday(base) === 6) delta = 0
      else if (delta < 0) delta += 7
      return plus(base, delta)
    }
    const n = token.endsWith('天后')
      ? Number(token.slice(0, -2))
      : token.startsWith('大后')
        ? 3
        : token.startsWith('后')
          ? 2
          : token.startsWith('明')
            ? 1
            : 0
    if (!Number.isInteger(n) || n < 0 || n > 36525) return fallback
    return plus(base, n)
  }
  // 日期清单模式：逐个取出文本里的日期说法，按 today 换算，同一个说法只记录一次
  if (opts.dates) {
    const found = []
    for (const match of source.matchAll(new RegExp(dateRx.source, 'g'))) {
      const day = parseDate(match[0], '')
      if (day && !found.some((item) => item.token === match[0] && item.day === day))
        found.push({ token: match[0], day })
    }
    return found
  }
  const clock = (s, fallback) => {
    const hit = s.match(
      /(下午|晚上|傍晚|中午|早上|上午|晚|早)?\s*(\d{1,2})(?:[点时:：])(?:(半)|(\d{1,2})分?)?/,
    )
    if (hit) {
      let h = +hit[2],
        m = hit[3] ? 30 : +(hit[4] || 0)
      if (h < 12 && /下午|晚上|傍晚|晚|中午/.test(hit[1])) h += 12
      if (h < 24 && m < 60) return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0')
    }
    return /晚上|今晚|明晚|傍晚/.test(s)
      ? '20:00'
      : /早上|明早|清晨/.test(s)
        ? '07:00'
        : /上午/.test(s)
          ? '09:00'
          : /中午/.test(s)
            ? '12:00'
            : /下午/.test(s)
              ? '15:00'
              : fallback
  }
  const parts = source
    .split(/[，。！？,；;!\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  const school = /春游|秋游|研学|学校|运动会|家长会|开学|校服|上学|课堂|返校|班级|作业/.test(source)
  const moving = /搬家|搬新家|乔迁搬|搬去|搬进|搬到|搬家公司/.test(source)
  const party = /聚会|生日|聚餐|请客|一桌菜|家宴|宴请|派对|年夜饭|请.*吃饭|聚一聚/.test(source)
  const trip =
    /去.{1,10}(?:玩|游|逛|看|住)|旅行|旅游|出游|自驾|出行|郊游|游玩|一日游|露营|野餐|度假|踏青|登山|爬山|带.{1,6}去|去.{1,10}(?:公园|乐园|海边|博物馆|景区|古镇)/.test(
      source,
    )
  const cleaning = /大扫除|打扫|清扫|整理房间|收拾屋|断舍离/.test(source)
  const camp = /露营|野餐|野营|去扎营/.test(source)
  const kind = school
    ? 'school'
    : moving
      ? 'home'
      : camp
        ? 'camp'
        : party
          ? 'party'
          : trip
            ? 'trip'
            : cleaning
              ? 'home'
              : 'other'
  const eventRx = school
    ? /春游|秋游|研学|家长会|开学|返校|上学|班级活动|运动会/
    : moving
      ? /搬家|搬新家|搬到/
      : camp
        ? /露营|野餐|野营|去扎营/
        : party
          ? /生日|宴|聚会|派对|聚餐/
          : trip
            ? /玩|出行|游|去/
            : /安排|计划/
  const eventPart =
    parts.find((p) => dateRx.test(p) && eventRx.test(p)) ||
    parts.find((p) => dateRx.test(p)) ||
    parts[0] ||
    ''
  const extractedDay = parseDate(eventPart, '')
  const chosenDay = valid(opts.day) ? opts.day : ''
  const day = chosenDay || extractedDay || base
  const capture = (re) => ((source.match(re) || [])[1] || '').trim()
  function numberText(raw, people = false) {
    let s = String(raw == null ? '' : raw)
      .replace(/[,，\s]/g, '')
      .replace(/两/g, '二')
    if (!s || s.length > 16) return ''
    let val = 0,
      unit = 0,
      digit = 0,
      subtotal = 0
    if (/^\d+(\.\d{1,2})?[万千百]?$/.test(s)) {
      val = parseFloat(s) * ({ 万: 10000, 千: 1000, 百: 100 }[s.slice(-1)] || 1)
    } else if (/^[零一二三四五六七八九十百千万]+$/.test(s)) {
      const units = { 十: 10, 百: 100, 千: 1000, 万: 10000 }
      for (const ch of s) {
        if (!units[ch]) {
          if (ch === '零') unit = 0
          digit = digit * 10 + '零一二三四五六七八九'.indexOf(ch)
        } else if (ch === '万') {
          unit = 10000
          val += (subtotal + digit || 1) * unit
          digit = subtotal = 0
        } else {
          unit = units[ch]
          subtotal += (digit || 1) * unit
          digit = 0
        }
      }
      val += subtotal + digit * (unit >= 100 ? unit / 10 : 1)
    } else return ''
    return val >= 0 && val <= (people ? 100000 : 1e10) && (!people || (Number.isInteger(val) && val > 0))
      ? String(Math.round(val * 100) / 100)
      : ''
  }
  const count =
    numberText(opts.count, true) ||
    numberText(
      capture(/([零一二三四五六七八九十百两\d]{1,8})\s*(?:个\s*人|人|位|口人|名(?:朋友|同学|同事|伙伴))/),
      true,
    )
  const budget =
    numberText(opts.budget) ||
    numberText(
      capture(
        /(?:预算|限额|控制在|不超过|费用|经费)\s*(?:约|是|为|有|共|大约)?\s*[:：]?\s*[¥￥]?\s*([0-9]+(?:[,，]\d{3})*(?:\.\d+)?(?:万|千|百)?|[零一二三四五六七八九十百千万两]+)/,
      ) ||
        capture(/(?:[¥￥])\s*(\d+(?:[,，]\d{3})*(?:\.\d+)?(?:万|千|百)?)/) ||
        capture(/(\d+(?:[,，]\d{3})*(?:\.\d+)?(?:万|千|百)?|[零一二三四五六七八九十百千万两]+)\s*[元块]/),
    )
  if (opts.hintsOnly) return { day: extractedDay, count, budget, kind }
  const who =
    capture(/(?:给|为|帮)(.{1,8}?)(?:办|庆祝|过|准备|的)?(?:生日|寿宴)/) ||
    capture(/(外婆|外公|爷爷|奶奶|爸爸|妈妈|老公|老婆|孩子|宝宝)(?:的|过)?生日/)
  const tasks = []
  function add(title, offset, time, steps, note, match) {
    let due = plus(day, offset)
    const custom =
      match && parts.find((p) => match.test(p) && (dateRx.test(p) || /[点时:：]\d|晚上|早上/.test(p)))
    if (custom) {
      const onEventDay = chosenDay && parseDate(custom, '') === extractedDay
      if (!onEventDay) due = parseDate(custom, due, day)
      time = clock(custom, time)
    }
    if (due < base) {
      due = base
      time = ''
    }
    if (due > day && day >= base) due = day
    tasks.push({ title, day: due, time, steps, note })
  }
  const dest =
    capture(
      /(?:去|到|前往|游览)\s*([\u3400-\u9fffA-Za-z·]{1,12}?)(?=游玩|一日游|两日游|玩|逛|看|旅行|旅游|自驾|度假|露营|野餐|出游|过周末|[，,。；\s\d]|$)/,
    ) || capture(/([\u3400-\u9fff]{2,6})(?:之旅|一日游|两日游)/).replace(dateRx, '')
  const cleaned = (parts.find((x) => eventRx.test(x)) || parts[0] || '')
    .replace(dateRx, '')
    .replace(/^(?:我要|我想|我们想|计划|准备|打算|记得|晚上|上午|早上|下午|中午|要)+/, '')
    .trim()
  const short = (s) => Array.from(s).slice(0, 24).join('')
  let title = short(cleaned || parts[0] || '家庭新计划')
  if (kind === 'camp') {
    const picnic = /野餐/.test(source) && !/露营|野营|扎营/.test(source)
    const activity = picnic ? '野餐' : '露营'
    const place = (dest || capture(/(?:在|去|到)([^，。；,\s]{2,10}?)(?:一起)?(?:野餐|露营|野营)/)).replace(
      /(?:露营|野餐|野营|一起|来一场|来一次|搞一次|搞一场|进行|参加|两天一夜)+$/,
      '',
    )
    const friends = /朋友|同学|同事|小伙伴|闺蜜|搭子/.test(source)
    title = short((place || (friends ? '好友' : '户外')) + activity)
    const where = place || (picnic ? '野餐地点' : '营地')
    const group = count ? count + ' 人' : '同行人数'
    const overnight = !picnic && /过夜|两天|一夜|留宿|住一晚/.test(source) && !/不过夜|不留宿/.test(source)
    add(
      place ? '核对' + place + '的开放时间' : '确认' + where + '和开放时间',
      -5,
      '12:00',
      [
        '从场地官方入口查开放时段、预约方式和费用',
        picnic
          ? '确认能否铺野餐垫或搭天幕，找一处有树荫的草地'
          : overnight
            ? '确认能否过夜、最晚入场时间和营位能容纳的帐篷数'
            : '查清允许扎帐篷的区域、离场时间和设备租借方式',
        '向大家发位置和场地规则，一起定个下雨时的备选地点',
      ],
      budget
        ? '总预算 ' + budget + ' 元，先扣除场地、交通和租借费用，再分配采购金额。'
        : '预约前确认人数变动或天气变化时的改期规则。',
      /预订场地|预约场地|订营位|预订营地/,
    )
    add(
      count ? '敲定 ' + group + '的集合和交通' : '确认同行人数和集合地点',
      -4,
      '18:00',
      [
        '请每位同行者确认能到的时间、出发地点和返程安排',
        '确认拼车座位或公共交通路线，给大件装备留出空间',
        '选定一个具体入口，把定位、集合时间和联络人发给大家',
      ],
      '请晚到的朋友直接联系一位已经到场的伙伴。',
      /确认人数|约车|拼车/,
    )
    add(
      picnic ? '分好野餐垫、餐具和游戏用品' : '分配帐篷、桌椅和公共装备',
      -3,
      '19:00',
      [
        picnic
          ? '按' + group + '核对野餐垫、折叠桌、杯子和餐具的数量'
          : '按' + group + '核对帐篷、折叠桌椅和照明设备的件数',
        overnight ? '每个人确认自己的睡袋、防潮垫和换洗衣物都已备齐' : '每个人确认自带水壶、外套和个人用品',
        '每类公共物品指定一位负责人，在计划里注明还缺什么，按需借用或租用',
      ],
      '把公共物品和个人物品分开写，避免大家都带了杯子却漏了桌子。',
      /装备分工|分配装备/,
    )
    add(
      count ? '采购 ' + group + '份餐食和饮品' : '采购餐食、饮品和消耗品',
      -1,
      '17:30',
      [
        '提前问好每个人的忌口，请自带餐食的人在群里说一声',
        '按' + group + '列出主食、水果、饮用水和纸巾用量，备上垃圾袋',
        budget
          ? '采购前核对 ' + budget + ' 元总预算的剩余额度，保留小票方便分摊'
          : '集中采购缺少的物品，收好小票方便分摊',
      ],
      '给需要出发前再装包的食物单列一张清单，交给采购人核对。',
      /采购|买菜|买饮料|买食材/,
    )
    add(
      '出发前核对天气和装备',
      0,
      clock(eventPart, '08:00'),
      [
        '查看最新天气和场地公告，必要时启用备选安排',
        '请负责人对照清单检查公共装备和餐食，确认装车或带上',
        '汇总到场和出发情况，发一次最终集合位置',
      ],
      '离开前按同一份清单收回物品，检查草地上有没有落下东西。',
    )
  } else if (kind === 'trip') {
    const outdoors = /露营|野餐|爬山|登山/.test(source)
    const place = dest || '目的地'
    const mode = capture(/(露营|野餐|自驾游|爬山|一日游|两日游|三日游|登山)/)
    const family = /爸妈|父母|老人|爷爷|奶奶/.test(source)
    title = short((dest || '家庭') + (mode || '小旅行'))
    add(
      budget ? '安排 ' + budget + ' 元出行预算' : '敲定同行人数和行程',
      -4,
      '18:00',
      [
        count
          ? '核对 ' + count + ' 位同行者的出发和最晚返程时间'
          : '问清谁一起去、几点能出发和最晚几点回家',
        budget
          ? '把往返交通、门票和餐费逐项估价，对照 ' + budget + ' 元总额'
          : '选出最想去的两个地方，查一下相隔多远',
        family ? '在两段行程之间留出坐下休息的时间' : '把集合地点和时间发给同行的人',
      ],
      budget ? '把确定要花的钱先扣掉，余下的留给吃饭和临时交通。' : '给行程留出空档，方便临时改动。',
    )
    add(
      outdoors ? '确认场地和开放时间' : '核对' + (dest || '景点') + '预约要求',
      -3,
      '12:00',
      [
        '从场地官方入口查当天开放时间和入场要求',
        outdoors
          ? '核对可活动的范围，找好附近洗手间和避雨点'
          : '按' + (count ? count + ' 人' : '同行人数') + '查看可约时段，确认需要带哪些证件',
        '将预约结果和入口位置保存到手机，发给家人',
      ],
      '预约信息会变化，最终以场地当天公告为准。',
      /预约|门票/,
    )
    add(
      /自驾|开车/.test(source) ? '查好停车点和返程路线' : '确认去' + place + '的往返路线',
      -2,
      '19:00',
      [
        '从集合点查到第一个目的地的用时',
        /自驾|开车/.test(source)
          ? '选好两个停车点，记下收费方式和步行距离'
          : '对照抵达时间选车次，给换乘留出时间',
        '倒推最晚返程时间，把路线截图发给同行的人',
      ],
      '把返程也安排好，避免玩到太晚才发现赶不上车。',
      /车票|路线|交通/,
    )
    add(
      '收好行李和随身用品',
      -1,
      '20:00',
      [
        '查' + place + '天气，按温度准备外套和雨具',
        '核对入场凭证，把需要的证件放在随身小包里',
        outdoors ? '装好坐垫、水、便当和垃圾袋' : '备好水、纸巾、充电线和充满电的充电宝',
      ],
      '把第二天要带的包放在玄关，随手贴一张临出门再拿的物品清单。',
      /行李|打包|收拾|收好|准备好/,
    )
    add(
      '出发前再核对一次',
      0,
      clock(eventPart, '07:30'),
      ['确认路线、天气和开放情况有没有变化', '清点人数、随身包和票证，再向家人确认集合点'],
      '若有变化，只发一份更新后的安排，避免家人看错时间。',
    )
  } else if (kind === 'party') {
    const birthday = /生日/.test(source),
      home = /在家|家里|做菜|一桌菜|下厨|家宴|年夜饭/.test(source)
    const person = who || '寿星'
    title = birthday
      ? who
        ? who + '的生日' + (home ? '家宴' : '聚会')
        : '家庭生日会'
      : home
        ? '家庭聚餐'
        : title
    add(
      count ? '核对 ' + count + ' 人的到场时间' : '确认来客和聚会时间',
      -5,
      '19:00',
      [
        '问清每位来客是否到场，孩子也算进人数',
        '记下忌口和偏好的口味，确定开饭时间',
        '把详细位置和到达方式发给来客',
      ],
      budget
        ? '总预算 ' + budget + ' 元，先留出餐费，再考虑布置和礼物。'
        : '有变化时只需要更新最终人数和开饭时间。',
    )
    if (birthday)
      add(
        '为' + person + '准备生日惊喜',
        -3,
        '18:00',
        [
          '问家人' + person + '喜欢的口味，核对有没有忌口',
          '按' + (count ? count + ' 人' : '来客人数') + '选蛋糕，预约取货时段并核对祝福语',
          '指定一位家人取蛋糕，另备蜡烛和合影道具',
        ],
        '把蛋糕取货凭证交给负责的人，提前确认冰箱是否有空间。',
        /蛋糕|礼物/,
      )
    if (home) {
      add(
        '列好' + (count ? count + ' 人份' : '') + '菜单和采购清单',
        -2,
        '19:30',
        [
          '按凉菜、热菜、汤和主食列菜单，标出能提前做的菜',
          '对照冰箱库存，把缺的食材按蔬菜、肉蛋和调味料分组',
          '按人数检查碗筷、杯子和座椅，缺的提前借好',
        ],
        '尽量错开需要同一个灶台的菜，最后一道菜选能快速出锅的。',
        /菜单/,
      )
      add(
        '买齐食材，整理餐桌',
        -1,
        '17:30',
        [
          '按清单采购食材，到家后分类收好',
          '把饮料、餐巾纸和备用餐具集中放好',
          '提前腾出上菜和摆放甜点的位置',
        ],
        '把临时还要买的东西单独列给一位家人。',
        /买菜|采购/,
      )
      add(
        '安排上菜和合影',
        0,
        '10:00',
        [
          '从开饭时间倒推各道菜的开工时间',
          '请家人负责迎客、倒水和摆餐具',
          birthday ? '切蛋糕前请一位家人帮忙拍全家福' : '上齐菜后请大家合影留念',
        ],
        '留一个人负责招呼来客，厨房就能专心出菜。',
      )
    } else {
      add(
        '订好聚餐位置',
        -3,
        '12:00',
        [
          '按人数和预算选两家合适的餐厅',
          '确认座位、停车和能否带蛋糕',
          '预订后把地址、时间和订位姓名发给大家',
        ],
        '先问清改期和取消规则，再确认订位。',
        /订位|订餐|餐厅/,
      )
      add(
        '核对聚会当天的安排',
        0,
        '10:00',
        [
          '再次核对人数和到达时间',
          '请一人负责指路，一人负责拍照',
          birthday ? '拿好礼物和蛋糕，检查祝福卡' : '确认最晚离开时间和返程方式',
        ],
        '集合点写到具体入口，大家到场更方便。',
      )
    }
  } else if (moving) {
    title = '全家搬新家'
    add(
      '预约搬家公司和电梯',
      -7,
      '10:00',
      [
        '写清两边地址、楼层、电梯和大件数量',
        '问清报价是否包含搬运、拆装、停车及超时费用',
        '确认车辆到达时间，向两边物业预约搬运时段',
      ],
      budget
        ? '对照 ' + budget + ' 元预算，保留每项报价记录。'
        : '给搬运人员发一张大件照片，提前说明不好搬的地方。',
      /预约搬家|预订搬家/,
    )
    add(
      '分房间打包并贴标签',
      -3,
      '19:00',
      [
        '先收不常用的物品，重物装小箱',
        '每箱写上去哪个房间、箱号和主要内容',
        '拍下箱子标签，记好每间屋的箱数',
      ],
      '胶带、记号笔和剪刀最后再装箱。',
      /打包|装箱/,
    )
    add(
      '单独收好搬家当天要用的东西',
      -1,
      '20:00',
      [
        '把证件、钥匙和贵重物品放进随身包',
        '另装一个首晚用品箱，放洗漱用品、换洗衣物和充电线',
        '把新家地址和联系人发给家人',
      ],
      '首晚用品箱最后上车，到了新家先拿下来。',
    )
    add(
      '核对箱数，完成交接',
      0,
      '09:00',
      [
        '装车前后对照箱号清点，检查柜子和阳台',
        '拍下水电表读数，按约定交还钥匙',
        '到新家后按标签分房间摆放，再核对一次箱数',
      ],
      '先检查大件和易碎品，再和搬家公司核对结算单。',
    )
  } else if (school) {
    const activity = capture(/(春游|秋游|研学|家长会|开学|返校|班级活动|运动会|上学)/)
    const excursion = /春游|秋游|研学|运动会/.test(source)
    const gear = capture(/(?:要带|需带|带上|携带|自备|记得带|准备好)([^，。；,\n]{1,32})/)
    title = activity ? '孩子的' + activity + (excursion ? '准备' : '安排') : title
    add(
      '核对学校通知和集合时间',
      -2,
      '17:00',
      [
        '找到老师最新一条通知，记下日期、地点和到校时间',
        '查看是否需要提交回执，核对截止时间',
        '确认谁送、谁接，把集合点发给接送人',
      ],
      '如果群里有多条通知，先对照最后一次更新。',
      /回执|确认通知/,
    )
    if (excursion || gear || /午饭|午餐|便当/.test(source)) {
      const food = gear || '午餐和饮用水'
      add(
        '备好' + food,
        -1,
        '19:00',
        [
          '对照通知逐项确认需要带的东西，检查家里是否齐全',
          /饭|便当|午餐|餐食/.test(food)
            ? '准备合适的餐盒和餐具，把第二天要装的午餐写在便签上'
            : '把缺少的物品补齐，在个人用品上标好名字',
          /水/.test(food) ? '洗净水壶，装少量水倒置检查是否漏水' : '把第二天出门前才能装的东西写在便签上',
        ],
        '把便签贴在书包上，早上照着逐项装好。',
        /今晚|明晚|准备好|备好/,
      )
    }
    add(
      excursion ? '和孩子一起整理背包' : '整理要带的材料',
      -1,
      '20:00',
      excursion
        ? [
            '按通知摆好衣物、帽子和雨具',
            '把纸巾、垃圾袋放在外侧小袋，留出餐盒位置',
            '请孩子试背，拿出没有要求的重物',
          ]
        : [
            '按老师列的清单准备材料和文具',
            '检查需要签名的地方，材料装进同一个文件袋',
            '将文件袋和明天要穿的衣服放好',
          ],
      '让孩子自己找一遍常用物品，确保到时知道放在哪里。',
    )
    add(
      '出门前核对物品和接送',
      0,
      '07:00',
      [
        gear ? '对着清单确认已带上' + gear : '对照学校清单再清点一次',
        '确认孩子知道集合位置，和接送人再核对时间',
      ],
      '如果接送安排变化，及时告诉负责接送的家人。',
    )
  } else if (cleaning) {
    title = '家庭大扫除'
    add(
      '分好清洁区域',
      -1,
      '19:00',
      ['按厨房、卫生间和起居区分好范围', '确定每个人负责哪一区，约定一起收尾的时间'],
      '先处理家人最常用的地方。',
    )
    add(
      '清理台面和杂物',
      0,
      '09:00',
      ['把要归位、要送人和要丢的东西分开放', '先拿走明显的垃圾，再按使用位置归位'],
      '拿不准的物品单独放一个箱子，等家人确认。',
    )
    add(
      '从高到低清洁并收尾',
      0,
      '11:00',
      ['先擦柜面和桌面，再清理地面', '把垃圾带走，洗净抹布并归还工具'],
      '最后沿动线走一遍，看看是否还有东西挡路。',
    )
  } else {
    const actions = []
      .concat(...parts.map((x) => x.split(/、|然后|再去|接着|以及|还要|还得|并且/)))
      .map((x) => ({
        part: x,
        action: x
          .replace(dateRx, '')
          .replace(
            /^(?:早上|下午|晚上|上午|中午|今天|记得|我想|需要|我要|准备|计划|安排|打算|顺便|先|再|要)+/,
            '',
          )
          .trim(),
      }))
      .filter((x) => x.action && !/^(?:预算|合计|共|大约|预计|备注|地点|时间)/.test(x.action))
    const focus = short((actions[0] && actions[0].action) || title)
    title = focus
    if (actions.length < 3)
      add(
        '备齐「' + focus + '」所需物品',
        -1,
        '19:00',
        [
          '把需要的资料或物品逐项列出来，标出家里已有的',
          '补齐缺项，需他人提供的先发消息确认',
          budget ? '对照 ' + budget + ' 元预算核对花费' : '把准备好的东西放在一起，避免临时找不到',
        ],
        '如果有预约或截止时间，优先处理有时间限制的部分。',
      )
    for (const item of (actions.length ? actions : [{ part: source, action: focus }]).slice(0, 5)) {
      const a = short(item.action)
      const steps = /买|采购|下单/.test(a)
        ? [
            '检查库存，写清品名、规格和数量',
            '核对到手价、送达时间和退换条件',
            '按清单核对到货，收好购买凭证',
          ]
        : /预约|预订|订票|报名|办理/.test(a)
          ? [
              '找到官方办理入口，核对开放时间和所需资料',
              '确认姓名、日期和数量后再提交',
              '保存预约或办理凭证，记录下一步时间',
            ]
          : /学习|复习|练习|读书|看书|备考/.test(a)
            ? [
                '选定今天能完成的一节内容，备好材料',
                '留出一段不被打扰的时间完成练习',
                '合上资料回忆重点，记下下次从哪里开始',
              ]
            : /联系|通知|确认|沟通|打电话/.test(a)
              ? [
                  '列出需要联系的人和最想确认的问题',
                  '一次说明来意和希望回复的时间',
                  '收到回复后记下结论，更新相关安排',
                ]
              : [
                  '写下「' + a + '」做完后应得到的结果',
                  '预留一段完整时间，先完成最影响后续安排的部分',
                  '对照预期检查结果，把未完成的内容单独记下来',
                ]
      add(a, 0, clock(item.part, ''), steps, '完成后把结果留在备注里，方便家人接手。')
      const ownDay = parseDate(item.part, day)
      tasks[tasks.length - 1].day = chosenDay && (ownDay === extractedDay || ownDay > day) ? day : ownDay
    }
    if (tasks.length < 3)
      add(
        '检查「' + focus + '」的结果',
        0,
        '',
        ['对照原计划，确认还有没有遗漏', '把结果和后续时间告诉需要知道的家人'],
        '有后续事项可以单独补一项待办。',
      )
  }
  return { title, day, kind, tasks }
}

module.exports = { planHints, suggestPlan, dateMentions, weekdayLabel }
