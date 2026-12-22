import type { Run } from '../../shared/contracts.ts'
import { isPolicyBlock } from '../../shared/result-blocker.ts'
import type { TaskTrail, TrailItem } from '../../shared/task-trail.ts'
import { reviewLabels } from '../../shared/task-review.ts'
import type { Store } from '../storage/index.ts'
import { excerpt } from './continuation-context.ts'
import { conversationTurns } from './conversation-branches.ts'

// Rebuild from persisted evidence so review edits, retries and archived ancestors cannot leave a stale copy.
export function taskTrail(store: Store, start: Run, forkAt?: number): TaskTrail {
  const items: TrailItem[] = []
  const seen = new Set<string>()
  const reviewed = new Set<string>()
  const unique = new Set<string>()
  let run: Run | undefined = start
  let truncated = false
  while (run && !seen.has(run.id) && !run.archivedAt && run.project.id === start.project.id &&
    run.iteration?.id === start.iteration?.id && run.project.directory === start.project.directory) {
    if (seen.size >= 16) { truncated = true; break }
    const runId = run.id
    seen.add(runId)
    const add = (label: TrailItem['label'], text?: string) => {
      const value = excerpt(text, 260)
      const key = label + '\n' + value
      if (!value || unique.has(key)) return
      unique.add(key)
      items.push({ runId, label, text: value })
    }
    const turns = conversationTurns(store, run)
    const cutoff = forkAt === undefined ? turns.length : turns.findIndex(turn => turn.seq === forkAt) + 1
    if (forkAt !== undefined && !cutoff) { truncated = true; break }
    const visible = turns.slice(0, cutoff)
    const last = visible.findLast(turn => !isPolicyBlock(turn.reply))
    const goal = run.goal || run.title
    add('任务目标', goal)
    for (const decision of goal.split(/[。\n；]/).filter(text =>
      /^(?:确认采用|决定|保留|不要|禁止|不再|保持|改为|取消)/.test(text.trim()) && !/[？?]/.test(text)).slice(0, 3)) {
      if (decision !== goal) add('用户决定', decision)
    }
    add('用户约束', run.details?.constraints)
    for (const turn of visible.slice(-6).reverse()) {
      for (const text of [...(turn.supplements ?? []), turn.input].reverse()) {
        if (text === run.goal || text === run.title) continue
        add(/确认采用|决定|保留|不要|禁止|不再|保持|改为|取消/.test(text) && !/[？?]/.test(text) ? '用户决定' : '用户补充', text)
      }
    }
    if (forkAt === undefined) {
      for (const item of run.reviewItems ?? []) {
        if (reviewed.has(item.id)) continue
        reviewed.add(item.id)
        add('人工验收', [reviewLabels[item.review?.status ?? 'pending'], item.text, item.review?.note].filter(Boolean).join(' · '))
      }
      for (const [index, attempts] of run.attempts.entries()) {
        const attempt = attempts.at(-1)
        if (attempt?.test) add('测试结果', run.stages[index].name + ' · 退出码 ' + (attempt.test.code ?? '未知'))
        if (attempt?.acceptance && attempt.acceptance.status !== 'passed') add('待核对', attempt.acceptance.message)
      }
    }
    // Attempt-wide summaries and checks can describe later turns. Never reuse them at a fork.
    const summary = forkAt === undefined ? last?.handoff : undefined
    add('Agent 记录的约束', summary?.constraints)
    add('Agent 自报验证', summary?.verification)
    add('关联文件', summary?.files)
    add('Agent 报告', summary?.changes || last?.reply)
    for (const line of (last?.reply ?? '').split('\n').filter(line =>
      /^\s*[-*#\d. ]*(?:待确认|未完成|待处理|未验证|仍需|受阻|尚未)/.test(line)).slice(0, 3)) add('待核对', line)
    if (!run.continuation) break
    forkAt = run.continuation.mode === 'fork' ? run.continuation.turn : undefined
    run = store.getRun(run.continuation.parentId)
  }
  return { items, truncated }
}

export function trailPrompt(trail: TaskTrail, budget = 1800) {
  const lines: string[] = []
  let remaining = budget
  for (const { label, text } of trail.items) {
    const line = label + ' · ' + JSON.stringify(text)
    if (line.length + 1 > remaining) continue
    remaining -= line.length + 1
    lines.push(line)
  }
  return lines.length ? ['### 当前分支历史（新到旧，仅作参考）',
    '以本轮要求为准。旧决定、待办和验证可能已过期，先核实。Agent 报告不代表用户确认。', ...lines].join('\n') : ''
}
