import { resourceUse } from '../../shared/agent-guides.ts'
import type { GuideScope, GuideTask } from '../../shared/agent-guides.ts'
import { sharing } from '../../shared/task-context.ts'
import type { Resource, Stage } from '../../shared/contracts.ts'

// Match an explicit name only. An on-demand entry remains available.
export function excludedReference(goal: string, resources: Resource[], scope: GuideScope,
  stages: (Pick<Stage, 'allResources' | 'resourceIds'> & { api: boolean })[], task: GuideTask) {
  if (!stages.length) return
  const named = new Set<string>()
  for (const match of goal.matchAll(/(?:^|[\n，,。；;])\s*(?:请|并|please\s+)?(?:参考|查阅|使用|依据|use\b|consult\b)\s*[「“"《]?([^」”"》，,。；;\n]{1,150})(?=[」”"》，,。；;\n]|$)/gi)) {
    named.add(match[1].trim())
    if (named.size >= 20) break
  }
  if (!named.size) return
  const candidates = resources.filter(resource => named.has(resource.name))
  for (const name of named) {
    const matches = candidates.filter(resource => resource.name === name)
    if (matches.length && matches.every(resource => stages.every(stage =>
      resourceUse(resource, scope, stage, task) === 'unselected' || stage.api && sharing(resource, task, stage) === 'excluded'))) return name
  }
}

export type Preparation = {
  goal: string; readOnly: boolean; automaticTest: boolean; canReference: boolean; references?: string
  excludedName?: string; missingReference: boolean; protectionCandidate: boolean
}

export function preparationHints(input: Preparation) {
  const hints: ('analysis' | 'write' | 'test' | 'history' | 'reference' | 'protect' | 'resource')[] = []
  const goal = input.goal
  const analysis = /只(?:分析|读|做分析|评估|看)|仅(?:分析|评估)|(?:不要|不得|禁止|不)(?:修改|改动|写入)(?:代码|文件|工作区)|\bread.only\b|do not (?:edit|modify) (?:files|code)/i.test(goal)
  if (analysis && !input.readOnly) hints.push('analysis')
  if (!analysis && input.readOnly && /直接(?:修复|修改|实施)|(?:请|立即|顺手)(?:修复|修改|实现)|^(?:修复|实施|实现)|\b(?:fix|implement) (?:this|the)\b/i.test(goal)) hints.push('write')
  if (!input.automaticTest && /(?:自动|完成后|随后|并)(?:自动)?(?:执行|运行)(?:项目|全部|单元|回归)?测试|(?:automatically|then) run (?:the )?tests/i.test(goal)
    && !/(?:不要|无需|禁止|不必).{0,8}测试|do not.{0,20}tests/i.test(goal)) hints.push('test')
  if (input.canReference && !input.references?.trim() && /(?:参考|沿用|基于|接着)(?:上次|上一个|上一|之前的|历史)任务|previous task/i.test(goal)) hints.push('history')
  if (input.excludedName) hints.push('resource')
  if (input.missingReference) hints.push('reference')
  if (input.protectionCandidate) hints.push('protect')
  return hints
}

// Compare exact text, including whitespace. Code points keep surrogate pairs together.
export function goalChanges(original: string, edited: string) {
  const a = Array.from(original)
  const b = Array.from(edited)
  let start = 0
  let end = 0
  const limit = Math.min(a.length, b.length)
  while (start < limit && a[start] === b[start]) start++
  while (end < limit - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  return { before: a.slice(0, start).join(''), removed: a.slice(start, a.length - end).join(''),
    added: b.slice(start, b.length - end).join(''), after: a.slice(a.length - end).join('') }
}
