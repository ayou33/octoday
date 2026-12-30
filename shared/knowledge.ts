import type { Resource } from './contracts.ts'
import { retired } from './facts.ts'
import type { LearningReport } from './task-quality.ts'
import type { ExperienceRule } from './project-experiences.ts'

const normalize = (value?: string) => value?.normalize('NFKC').toLowerCase().trim() ?? ''
const words = (value?: string) => normalize(value).split(/[,、]/).map(word => word.trim()).filter(Boolean).sort().join(',')

export function sameScope(a: ExperienceRule, b: ExperienceRule) {
  return a.iterationId === b.iterationId && a.taskType === b.taskType && (a.knowledge ?? 'practice') === (b.knowledge ?? 'practice')
    && normalize(a.module) === normalize(b.module) && normalize(a.stageName) === normalize(b.stageName)
    && words(a.trigger) === words(b.trigger) && words(a.exclude) === words(b.exclude)
}

// Suggestions only. Shared vocabulary alone cannot establish that two policies mean the same thing.
export function ruleSignature(text: string) {
  const value = normalize(text).replace(/[\s\p{P}]/gu, '')
  const negative = /禁止|不允许|不要|不得|不可|不应|不能|无需|避免|关闭|禁用|移除|取消|不再|不需要|不|never|mustnot/.test(value)
  const numbers = normalize(text).match(/\d+(?:\.\d+)?/g)?.join(',') ?? ''
  const pairs = new Set<string>()
  const core = value.replace(/禁止|不允许|不要|不得|不可|不应|不能|无需|避免|关闭|禁用|移除|取消|不再|不需要|不|never|mustnot|允许|必须|需要|应该|开启|启用|保留|\d+/g, '')
  for (let i = 1; i < core.length; i++) pairs.add(core.slice(i - 1, i + 1))
  return { negative, numbers, pairs }
}

export function ruleRelation(a: ReturnType<typeof ruleSignature>, b: ReturnType<typeof ruleSignature>) {
  if (!a.pairs.size || !b.pairs.size) return
  let common = 0
  for (const pair of a.pairs) if (b.pairs.has(pair)) common++
  const similarity = 2 * common / (a.pairs.size + b.pairs.size)
  if (similarity < .62 || (common < 3 && similarity < 1)) return
  if (a.negative !== b.negative || a.numbers !== b.numbers) return 'conflict'
  return 'similar'
}

export type AdviceCode = 'outdated' | 'critical' | 'related'
export type Advice = { item: Resource; code: AdviceCode; title: string; detail: string; change?: Partial<Resource> }

export function materialAdvice(items: Resource[], report: LearningReport) {
  const byId = new Map(items.map(item => ['resource:' + item.id, item]))
  const advice: Advice[] = []
  for (const row of report.materials) {
    const item = byId.get(row.id)
    if (!item || retired(item)) continue
    if (row.outdated) advice.push({ item, code: 'outdated', title: '核对是否过期', detail: row.outdated + ' 条任务链标记了依据过期，请核对最新要求。' })
    else if (!item.critical && (row.missed >= 2 || row.passed >= 3)) advice.push({ item, code: 'critical', title: '建议标为关键资料',
      detail: row.missed + ' 条任务链漏核对，' + row.passed + ' 条链读取且关联验收通过。', change: { critical: true } })
  }
  for (const pair of report.pairs ?? []) {
    const left = byId.get(pair.left)
    const right = byId.get(pair.right)
    if (!left || !right || left.projectId !== right.projectId || retired(left) || retired(right) || left.relatedIds?.includes(right.id) || right.relatedIds?.includes(left.id)) continue
    if (left.iterationId && right.iterationId && left.iterationId !== right.iterationId) continue
    const [item, other] = right.iterationId ? [right, left] : [left, right]
    if ((item.relatedIds?.length ?? 0) >= 30) continue
    advice.push({ item, code: 'related', title: '建议关联「' + other.name + '」', detail: pair.chains + ' 条独立任务链在同一次任务中读取了两项正文。',
      change: { relatedIds: [...item.relatedIds ?? [], other.id] } })
  }
  return advice
}


const controlPhrases = new Set([
  '继续', '继续吧', '继续执行', '请继续', '确认', '确认继续', '确定', '好的', '好', '行', '可以', '是的', '是', '对',
  '没问题', '重试', '再试', '再试一次', '重试一次', '开始', '开始吧', '执行', '执行吧', '完成', '继续下一步', '下一步',
  'ok', 'okay', 'yes', 'continue', 'retry', 'confirm', 'go', 'start', 'next',
])
export function normalizeKnowledgeText(value: string) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[。.!！?？~～]+$/g, '')
}
export function isControlKnowledgeMessage(value: string) {
  const normalized = normalizeKnowledgeText(value)
  if (!normalized) return true
  if (controlPhrases.has(normalized)) return true
  if (normalized.length <= 12 && /^(?:请)?(?:继续|确认|好的|可以|行|重试|再试|执行|开始|按刚才|没问题).*$/.test(normalized)) return true
  return false
}
export function reliableKnowledgeMatch(left: string, right: string) {
  const a = normalizeKnowledgeText(left)
  const b = normalizeKnowledgeText(right)
  if (!a || !b) return false
  if (a === b) return true
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return shorter.length >= 4 && longer.includes(shorter)
}
