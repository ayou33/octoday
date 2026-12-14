import { taskTypeLabel } from '../../shared/context.ts'
import type { TaskType } from '../../shared/context.ts'
import type { Run } from '../../shared/contracts.ts'

const signals: [TaskType, RegExp][] = [
  ['requirements', /需求整理|梳理需求|整理需求|编写需求文档|撰写需求/],
  ['feasibility', /可行性|是否可行|方案对比|比较方案/],
  ['bugfix', /修复|排查|故障|闪退|报错|异常|失效|不生效|有问题|不正确|不对(?!齐)|闪烁|卡顿|\bbug\b/i],
  ['design', /设计稿|还原界面|视觉还原|像素对齐|figma|标注稿/i],
  ['integration', /联调|对接接口|接口对接|接入接口|接口字段|接口返回/],
  ['migration', /移植|迁移|参考工程/],
  ['refactor', /重构|性能优化|优化性能|降低耗时/],
  ['verification', /验收|回归测试|验证|复测/],
  ['development', /新增|实现|开发功能|添加功能/],
]
const categories: Partial<Record<TaskType, string[]>> = {
  requirements: ['需求', '验收'], design: ['设计'], integration: ['接口'], migration: ['参考'],
  verification: ['验收', '测试'], development: ['需求', '开发约定'], refactor: ['规范', '开发约定'],
}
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

export function taskFocus(run: Pick<Run, 'taskType' | 'goal' | 'title' | 'hasCustomTitle' | 'details' | 'brief'>, priorGoal?: string) {
  const goal = run.goal?.trim() || (run.hasCustomTitle ? run.title : '')
  const follow = /^(继续|落实|按刚才|剩下的|还是|仍然|其他保持|再调整)/.test(goal)
  const previous = follow && goal.length <= 40 ? priorGoal : undefined
  const visual = /间距|尺寸|对齐|动画|动效|字号|字体|颜色|样式|布局|圆角|透明度|宽度|高度|层级|回弹|淡出|淡入|像素|\bpx\b/i.test(goal)
  const current = signals.find(([, pattern]) => pattern.test(goal))?.[0]
  const type = run.taskType || current || (visual ? 'design' : undefined)
    || (previous ? signals.find(([, pattern]) => pattern.test(previous))?.[0] : undefined)
  const terms = keywords([goal, run.hasCustomTitle && run.title, run.details?.scope, run.details?.requirements,
    run.brief, previous].filter(Boolean).join(' ').slice(0, 4000))
  function hits(text: string) {
    const lower = text.toLowerCase()
    return terms.filter(term => lower.includes(term)).length
  }
  const boundary = /先.{0,8}(确认|方案|报告)|只(看|读|分析|评估)|不要(改|修改)|不改代码/.test(goal)
    ? '先核对只读或确认要求，未经允许不实施'
    : follow ? '核对前文指代、已确认决定和未完成项，保留无关行为'
    : /^(分析|看下|看看|解释|评估)|如何|有什么建议/.test(goal) ? '核对是否仅需分析或建议' : ''
  const visualHint = visual && !run.taskType && '涉及视觉或动效，核对目标状态与实际渲染，未实测时注明'
  const hint = [!run.taskType && type && (!visual || current) &&
    (!current && previous ? '结合上轮目标推测为' : '推测为') + taskTypeLabel(type), visualHint, boundary]
    .filter(Boolean).join('。')
  const relevant = type && Object.hasOwn(categories, type) ? categories[type as TaskType] ?? [] : []
  return { type, hits, hint, categories: visualHint ? [...relevant, '设计'] : relevant }
}

export type TaskFocus = ReturnType<typeof taskFocus>
type Source = { id: string; name: string; category: string; content: string; prompt: string; reference: boolean }

export function rankSources<T extends Source>(sources: T[], focus: TaskFocus, selected: Set<string>) {
  return sources.map(source => {
    const pinned = selected.has(source.id)
    const name = focus.hits(source.name)
    const body = source.reference ? 0 : focus.hits(source.content) + focus.hits(source.prompt)
    const category = focus.categories.includes(source.category) || focus.hits(source.category) > 0
    const score = (pinned ? 20 : 0) + Math.min(name, 3) * 3 + Math.min(body, 4) + (category ? 2 : 0)
    const reason = name ? '名称与任务关键词匹配' : body ? '正文或解析要求与任务关键词匹配' : category ? '分类与任务相关' : ''
    return { source, score, reason, pinned }
  }).sort((a, b) => b.score - a.score)
}

// Redistribute space left by short elements without letting one document crowd out all others.
export function sourceBudgets(rows: ReturnType<typeof rankSources>, budget = 8000) {
  let pending = rows.filter(row => !row.source.reference)
  const limits = new Map<string, number>()
  while (pending.length) {
    const weights = pending.map(row => 1 + Math.min(3, row.score))
    const unit = budget / weights.reduce((a, b) => a + b, 0)
    const next = pending.filter(({ source, score }, index) => {
      const cap = Math.min(source.content.length, score ? 3200 : 1800)
      if (cap > weights[index] * unit) return true
      limits.set(source.id, cap)
      budget -= cap
      return false
    })
    if (next.length === pending.length) {
      pending.forEach(({ source }, index) => limits.set(source.id, Math.floor(weights[index] * unit)))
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
