import { taskTypeLabel } from '../../shared/context.ts'
import type { TaskType } from '../../shared/context.ts'
import type { Run } from '../../shared/contracts.ts'

const businessSubject = /业务逻辑|业务流程|规则|领取条件|触发条件|结算方式|计算方式|发放方式|领取次数|领取上限/
const businessChange = new RegExp([
  '业务调整|业务(?:规则|逻辑|流程)?变更',
  `(?:调整|修改|变更|更改)[^，。；、不\\n]{0,12}(?:${businessSubject.source})`,
  `(?:${businessSubject.source})(?:调整|改为|改成|变更为|从.{1,12}改)`,
].join('|'))

const signals: [TaskType, RegExp][] = [
  ['requirements', /需求整理|梳理需求|整理需求|编写需求文档|撰写需求/],
  ['feasibility', /可行性|是否可行|方案对比|比较方案/],
  ['bugfix', /修复|排查|故障|闪退|报错|异常|失效|不生效|有问题|不正确|不对(?!齐)|闪烁|卡顿|\bbug\b/i],
  ['design', /设计稿|还原界面|视觉还原|像素对齐|figma|标注稿/i],
  ['integration', /联调|对接接口|接口对接|接入接口|接口字段|接口返回/],
  ['migration', /移植|迁移|参考工程/],
  ['refactor', /重构|性能优化|优化性能|降低耗时/],
  ['business-change', businessChange],
  ['verification', /验收|回归测试|验证|复测/],
  ['development', /新增|实现|开发功能|添加功能/],
]
const categories: Partial<Record<TaskType, string[]>> = {
  requirements: ['需求', '验收'], design: ['设计'], integration: ['接口'], migration: ['参考'],
  'business-change': ['需求', '验收', '开发约定'],
  verification: ['验收', '测试'], development: ['需求', '开发约定'], refactor: ['规范', '开发约定'],
}
const genericTerms = new Set('列表 清单 文档 说明 资源 资料 页面 信息 数据 记录 查看 核对 调整 排查 分析 需求 相关 逻辑 使用 输出 对应 处理 读取 保留 任务 id list report docs data'.split(' '))
const noise = new Set('一下 看下 这个 任务 当前 继续 之前 需要 相关 进行 问题 还有 剩下 下的 其他 保持 不变 修复 优化 实现 根据'.split(' '))

function keywords(input: string) {
  const words = new Set<string>()
  for (const token of input.toLowerCase().match(/[\p{Script=Han}]+|[a-z][a-z0-9_]+/gu) ?? []) {
    if (/^[a-z]/.test(token)) words.add(token)
    else for (let i = 1; i < token.length && words.size < 48; i++) {
      const word = token.slice(i - 1, i + 1)
      if (!noise.has(word)) words.add(word)
    }
    if (words.size >= 48) break
  }
  return [...words]
}

const aliases = [
  ['余额', '金币', '资产', '钱包'], ['领取奖励', '领奖', '奖励结算'],
  ['弹窗', '对话框', 'dialog', 'modal'], ['登录', '登陆', 'login'],
  ['动效', '动画', 'animation'], ['接口', 'api'],
]

function balancedTerms(input: string) {
  const middle = Math.floor(input.length / 2)
  return [...new Set([...keywords(input).slice(0, 32),
    ...keywords(input.slice(Math.max(0, middle - 12))).slice(0, 16), ...keywords(input.slice(-24))])]
}

const visualPattern = /间距|尺寸|对齐|动画|动效|字号|字体|颜色|样式|布局|圆角|透明度|宽度|高度|层级|回弹|淡出|淡入|像素|\bpx\b/i
// v1 baseline for the offline goal-only comparison.
export function legacyNameScore(goal: string) {
  const terms = keywords(goal)
  return (name: string) => {
    const lower = name.toLowerCase()
    return Math.min(3, terms.filter(term => lower.includes(term)).length) * 3
  }
}

export function legacyType(goal: string) {
  return signals.find(([type, pattern]) => type !== 'business-change' && pattern.test(goal))?.[0] ?? (visualPattern.test(goal) ? 'design' : undefined)
}

function intents(goal: string) {
  // An implementation mentioned inside an alternative is not an instruction to build it.
  if (/哪个(?:方向|方案)?更(?:合理|好|适合|合适)|如何选择方案|对比.{0,10}方案的优缺点/.test(goal) &&
    !/并(?:直接)?(?:实施|实现|修改)|选定后|然后(?:实施|实现)/.test(goal)) {
    const types: TaskType[] = ['feasibility']
    return { first: types[0], types, visual: false, investigation: false, analysis: false }
  }
  const positive = goal.replace(/(?:不要|不用|无需|不必|禁止|不允许|暂不|不做|别|不再|不)(?:再|做|进行|去)?(?:修复|排查|验证|验收|复测|实现|新增|重构|联调|对接接口|迁移|优化性能|还原界面|业务调整|调整|修改|变更|更改)/g, ' ')
  const actions = positive.replace(/(?:现有|当前|已有|分析|检查|查看)实现|实现(?:方式|方案|原理|细节|逻辑|代码|情况)/g, ' ')
  const investigation = /排查|排障|定位原因|分析原因|为什么|原因分析/.test(actions)
  const analysis = /(?:分析|梳理|解释|查看|了解)[^，。；\n]*(?:实现|逻辑|策略|机制|流程)/.test(positive)
  const types = signals.filter(([type, pattern]) => {
    if (type === 'bugfix' && (investigation || analysis) && !/修复|解决|修正|修好/.test(actions)) return false
    if (type === 'development' && (investigation || analysis) && !/新增|开发功能|添加功能/.test(actions)) return false
    return pattern.test(actions)
  }).map(([type]) => type)
  const visual = visualPattern.test(positive)
  if (visual && !types.includes('design')) types.push('design')
  const first = /^(?:请|先|只需|仅需|只|仅|帮我|\s)*(?:验证|复测|验收|回归测试)/.test(positive) ? 'verification'
    : types.includes('development') && !/如何实现/.test(positive)
      && !types.some(type => ['requirements', 'feasibility', 'bugfix', 'migration', 'refactor', 'business-change'].includes(type)) ? 'development'
    : types[0]
  return { first, types, visual, investigation, analysis }
}

export function shortFollow(goal: string) {
  return goal.length <= 40 && /^(继续|落实|按刚才|剩下的|还是|仍然|其他保持|再调整|开始实施)/.test(goal)
}

export function taskFocus(run: Pick<Run, 'taskType' | 'goal' | 'title' | 'hasCustomTitle' | 'details' | 'brief'>, priorGoal?: string, stageName = '') {
  const goal = run.goal?.trim() || (run.hasCustomTitle ? run.title : '')
  const follow = shortFollow(goal)
  const previous = follow ? priorGoal : undefined
  const current = intents(goal)
  const inherited = !current.first && !current.investigation && !current.analysis && previous ? intents(previous) : undefined
  const active = inherited ?? current
  const type = run.taskType || active.first
  const secondary = run.taskType ? [] : active.types.filter(item => item !== type)
  const input = [goal, run.hasCustomTitle && run.title, run.details?.scope, run.details?.requirements,
    run.brief, previous].filter(Boolean).join(' ').toLowerCase()
  // Interleave to keep the goal and supporting context in a bounded scan.
  const primary = balancedTerms(goal)
  const context = balancedTerms(input)
  const terms = [...new Set(Array.from({ length: Math.max(primary.length, context.length) },
    (_, index) => [primary[index], context[index]]).flat().filter(Boolean))].slice(0, 64)
  const related = aliases.filter(group => group.some(word => input.includes(word))).flat()
  function hits(text: string) {
    const lower = text.toLowerCase()
    let count = 0
    for (const term of terms) if (lower.includes(term)) count++
    return count
  }
  function aliasHit(text: string) {
    if (!related.length) return false
    const lower = text.toLowerCase()
    return related.some(word => lower.includes(word))
  }
  const boundary = /先.{0,8}((?<!已)确认|方案|报告|分析)|等.{0,6}确认|只(看|读|分析|评估|验证|复测)|仅(验证|分析)|不要(改|修改|修复)|不改代码/.test(goal)
    ? '先核对只读或确认要求，未经允许不实施'
    : follow ? '核对前文指代、已确认决定和未完成项，保留无关行为'
    : /^(分析|看下|看看|解释|评估)|如何|有什么建议/.test(goal) ? '核对是否仅需分析或建议' : ''
  const visualHint = active.visual && !run.taskType && '涉及视觉或动效，核对目标状态与实际渲染，未实测时注明'
  const diagnostic = !run.taskType && !type && (current.investigation ? '排查原因，区分现象、证据和推断'
    : current.analysis ? '分析现有实现，说明执行路径和适用条件' : '')
  const issueLookup = /(?:issue|bug|问题|缺陷|工单|任务)\s*(?:id\b|编号|链接|连接)|(?:处理|核对|修复)(?:以下|这些)?(?:问题|缺陷|工单)\s*[:：]?\s*#?\d/i.test(goal)
  const hint = [diagnostic, !run.taskType && type && (inherited ? '结合上轮目标推测为' : '推测为') + taskTypeLabel(type),
    secondary.length && '同时涉及' + secondary.map(taskTypeLabel).join('、'), visualHint, boundary,
    issueLookup && '区分清单自编号、原始问题编号和工作台详情引用。仅引用可核实的编号或链接，缺失时说明'].filter(Boolean).join('。')
  const relevant = [type, ...secondary].flatMap(item => item && Object.hasOwn(categories, item) ? categories[item as TaskType] ?? [] : [])
  const stageCategories = intents(stageName).types.flatMap(item => categories[item] ?? [])
  if (/测试|验收/.test(stageName)) stageCategories.push('测试', '验收')
  if (/设计/.test(stageName)) stageCategories.push('设计')
  if (/接口/.test(stageName)) stageCategories.push('接口')
  const subjectTerms = terms.filter(term => !genericTerms.has(term) && !(issueLookup && /^(?:issue|bug)$/.test(term)))
  const subjectHit = (text: string) => {
    const lower = text.toLowerCase()
    return subjectTerms.some(term => lower.includes(term))
  }
  // Paths often share git, workspace or web with unrelated verification logs.
  const historyTerms = balancedTerms(goal.replace(/(?:[a-z]:[\\/]|\/(?!\/))\S+/gi, ' '))
    .filter(term => !genericTerms.has(term))
  const historyHit = (text: string) => {
    const lower = text.toLowerCase()
    return historyTerms.some(term => lower.includes(term))
  }
  const issueSource = (name: string) => issueLookup && /(?:bug|issue|问题|缺陷|工单|任务)[ _-]*(?:list|列表|清单|跟踪表)|^issues$/i.test(name)
  const retry = /^(?:请)?(?:重试|再试一次|retry)\s*[。！!]?$/i.test(goal)
  const historyQuery = /历史|复盘|以往|之前的任务|执行记录|项目指令|past runs|history/i.test(goal)
  return { type, secondary, hits, subjectHit, aliasHit, hint, issueSource, issueLookup, retry, historyQuery, historyHit, follow,
    categories: [...new Set(relevant)], stageCategories,
    phrase: (name: string) => name.trim().length >= 3 && input.includes(name.trim().toLowerCase()) }
}

export type TaskFocus = ReturnType<typeof taskFocus>
type Source = { id: string; name: string; category: string; content: string; prompt: string; reference: boolean }

export function rankSources<T extends Source>(sources: T[], focus: TaskFocus, selected: Set<string>, matches?: Map<string, import('./resource-selection.ts').Match>) {
  return sources.map(source => {
    const pinned = selected.has(source.id)
    const name = focus.hits(source.name)
    const body = source.reference ? 0 : focus.hits(source.content) + focus.hits(source.prompt)
    const category = focus.categories.includes(source.category) || focus.hits(source.category) > 0
    const phrase = focus.phrase(source.name)
    const alias = focus.aliasHit(source.name) || (!source.reference && !body && focus.aliasHit(source.content))
    const stage = focus.stageCategories.includes(source.category)
    const match = matches?.get(source.id)
    const score = (match?.score ?? 0) + (pinned ? 32 : 0) + (phrase ? 5 : 0) + (stage ? 3 : 0) + (alias ? 1 : 0) + Math.min(name, 3) * 3 + Math.min(body, 4) + (category ? 2 : 0)
    const reason = match ? match.reason : phrase ? '名称与任务词组一致' : name ? '名称与任务关键词匹配' : body ? '正文或解析要求与任务关键词匹配'
      : stage ? '分类与当前阶段相关' : category ? '分类与任务相关' : alias ? '关联业务词匹配' : ''
    return { source, score, reason, pinned }
  }).sort((a, b) => b.score - a.score)
}

// Redistribute space left by short elements without letting one document crowd out all others.
export function sourceBudgets(rows: ReturnType<typeof rankSources>, budget = 8000) {
  let pending = rows.filter(row => !row.source.reference)
  const limits = new Map<string, number>()
  // Give explicit and critical documents a shared floor. Unused space goes back to the pool.
  const priority = pending.filter(row => row.pinned)
  const floor = Math.floor(budget * 0.4 / Math.max(1, priority.length))
  for (const { source } of priority) {
    const reserved = Math.min(3200, source.content.length, floor)
    limits.set(source.id, reserved)
    budget -= reserved
  }
  while (pending.length) {
    const weights = pending.map(row => row.pinned ? 6 : 1 + Math.min(4, row.score))
    const unit = budget / weights.reduce((a, b) => a + b, 0)
    const next = pending.filter(({ source, score }, index) => {
      const cap = Math.min(source.content.length, score ? 3200 : 1800)
      const rest = cap - (limits.get(source.id) ?? 0)
      if (rest > weights[index] * unit) return true
      limits.set(source.id, cap)
      budget -= rest
      return false
    })
    if (next.length === pending.length) {
      pending.forEach(({ source }, index) => limits.set(source.id, (limits.get(source.id) ?? 0) + Math.floor(weights[index] * unit)))
      break
    }
    pending = next
  }
  return limits
}

export function focusedExcerpt(input: string, limit: number, focus: TaskFocus) {
  const text = input.trim()
  if (text.length <= limit) return text
  if (limit < 40) return text.slice(0, limit).toWellFormed()
  const step = Math.min(480, Math.floor(limit / 3))
  let best = 0
  let start = 0
  for (let offset = 0; offset < text.length; offset += step) {
    const chunk = text.slice(offset, offset + step + 24)
    const count = focus.hits(chunk)
    const score = count && count * 3 + Number(/必须|禁止|不得|验收|约束/.test(chunk))
    if (score > best) {
      best = score
      start = offset
    }
  }
  if (start + step < limit - 25 || !best) return text.slice(0, limit - 1).toWellFormed() + '…'
  const head = Math.min(160, Math.floor(limit / 6))
  const marker = '\n…相关片段…\n'
  const size = limit - head - marker.length - 1
  // Prefer a nearby heading or paragraph boundary when it keeps the matching window in view.
  const earliest = Math.max(head, start + step + 24 - size)
  const prefix = text.slice(earliest, start)
  const heading = prefix.lastIndexOf('\n#')
  const boundary = heading >= 0 ? heading : prefix.lastIndexOf('\n\n')
  const aligned = boundary >= 0 ? earliest + boundary + 1 : Math.max(head, start - Math.floor((size - step) / 2))
  const from = Math.min(text.length - size, aligned)
  return (text.slice(0, head) + marker + text.slice(from, from + size) + (from + size < text.length ? '…' : '')).toWellFormed()
}
