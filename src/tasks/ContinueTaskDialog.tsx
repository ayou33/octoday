import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { continuationLabels, continuationSession } from '../../shared/continuations.ts'
import type { SessionContextUsage } from '../../shared/continuations.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Catalog, Dispatch, Run } from '../../shared/contracts.ts'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { readOnlyBlocker, readOnlyWarning } from '../../shared/read-only.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import { reviewImageId } from '../../shared/task-review.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { read, request } from '../api.ts'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { draftPrefix, restoreText } from './task-draft.ts'
import { useTaskDraft } from './useTaskDraft.tsx'
import { taskGoalPayload, taskGoalValue } from './task-goal.ts'
import { Check, Dialog, DisclosureSummary, EditForm } from '../components/ui.tsx'

export function ContinueTaskDialog({ dataDirectory, parent, reviewItem, handoffOnly, catalog, close, onStart }: {
  dataDirectory: string; parent: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; catalog: Catalog; close: () => void; onStart: (run: Run) => void
}) {
  const [goal, setGoal] = useState(() => {
    if (!reviewItem) return taskGoalValue()
    const evidence = reviewItem.review?.evidence
    const attempt = evidence && parent.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
    const reference = evidence && [parent.stages[evidence.stage]?.name, `第 ${evidence.attempt} 次尝试`,
      evidence.kind === 'files' ? evidence.path : `测试退出码 ${attempt?.test?.code ?? '未知'}`].filter(Boolean).join(' · ')
    const text = [`修正验收项「${reviewItem.text}」`, reviewItem.review?.note, reference && `已有证据 · ${reference}`].filter(Boolean).join('\n\n')
    return { ...taskGoalValue(), text }
  })
  const [includeScreenshot, setIncludeScreenshot] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [write, setWrite] = useState(false)
  const [requestIds] = useState(() => ({ resume: crypto.randomUUID(), handoff: crypto.randomUUID(), write: crypto.randomUUID(), inspect: crypto.randomUUID() }))
  const recovering = parent.status === 'interrupted'
  const source = continuationSession(parent)
  const sourceEngine = source?.engine ?? parent.stages[parent.stageIndex]?.engine
  const readOnly = (recovering && parent.stages[parent.stageIndex]?.kind === 'test') || (!!sourceEngine && sourceEngine.mode !== 'agent')
  const inspectReason = sourceEngine && readOnlyBlocker(sourceEngine, parent.project, parent)
  const warning = (inspect || (!write && parent.readOnly)) && readOnlyWarning(sourceEngine)
  const canResume = !handoffOnly && !write && !inspect && !!source && !isApiExecutor(source.engine)
  const empty = !goal.text.trim() && !goal.images.length
  const instructionChoices = effectiveInstructionChoices(catalog.instructions, catalog.skills, parent.project,
    { engine: sourceEngine, apiFiles: parent.apiFiles, directory: parent.workspaceDirectory ?? parent.project.directory })

  const draft = useTaskDraft(draftPrefix(dataDirectory, parent.project.id, parent.iteration?.id,
    parent.workspaceDirectory, undefined, parent.id, reviewItem?.id), { text: goal.text }, (saved, initial) => {
    setGoal(current => ({ ...current, text: restoreText(initial.text, current.text, saved.text) }))
  })

  async function start(mode: 'resume' | 'handoff') {
    const result = await request<Run>('/runs', 'POST', {
      requestId: requestIds[inspect ? 'inspect' : write ? 'write' : mode], projectId: parent.project.id, iterationId: parent.iteration?.id, ...await taskGoalPayload(goal), brief: '',
      taskType: parent.taskType ?? '', readOnly: inspect || undefined,
      approvalMode: recovering || write ? 'manual' : parent.approvalMode,
      continuation: { parentId: parent.id, mode, write: write || undefined, reviewItemId: reviewItem?.id,
        includeReviewScreenshot: includeScreenshot || undefined },
    } satisfies Dispatch)
    draft.finish()
    onStart(result)
  }

  const shortcutHint = write ? 'Ctrl+Enter 开启写入会话 · Esc 取消' : canResume
    ? 'Ctrl+Enter 继续当前会话 · Ctrl+Shift+Enter 使用交接开启新会话 · Esc 取消'
    : 'Ctrl+Shift+Enter 使用交接开启新会话 · Esc 取消'

  return <Dialog title={recovering ? '恢复中断任务' : '继续修改'} note={shortcutHint} onClose={close}>
    <EditForm onClose={close} submitLabel={write ? '开启写入会话' : continuationLabels[canResume ? 'resume' : 'handoff']} submitDisabled={empty}
      shortcuts={write ? { submit: 'Control+Enter' } : canResume ? { submit: 'Control+Enter', save: 'Control+Shift+Enter' } : { submit: 'Control+Shift+Enter' }}
      onSubmit={() => start(canResume ? 'resume' : 'handoff')}
      onSave={canResume ? () => start('handoff') : undefined} saveLabel={continuationLabels.handoff} saveDisabled={empty}>
      {draft.notice}
      <RichTextInput autoFocus label="任务目标" value={goal} placeholder="说明这次要修改什么" onChange={setGoal}
        instructions={instructionChoices} projectId={parent.project.id} />
      {reviewItem && <a href={`#/runs/${encodeURIComponent(parent.id)}?review=1`} target="_blank" rel="noreferrer">查看原验收记录</a>}
      {reviewItem?.review?.screenshot && <div>
        <Check checked={includeScreenshot} onChange={setIncludeScreenshot}>随任务发送验收截图给执行器</Check>
        <a href={goalImageUrl(parent.id, reviewImageId(reviewItem.id))} target="_blank" rel="noreferrer">查看原验收截图</a>
      </div>}
      {recovering && <p className="caption">先核对工作区已有改动，再填写接下来要做什么。{parent.readOnly && !write ? '只读续接会拒绝额外授权。' : '写入时使用手动授权。'}</p>}
      {recovering && !!parent.recovery?.followups.length && <details className="optional-fields">
        <DisclosureSummary>未发送的补充消息</DisclosureSummary>
        <div className="optional-body">{parent.recovery.followups.map(item => <div key={item.id} className="recovery-draft">
          <p>{item.text}</p>
          <button type="button" className="button compact" onClick={() => setGoal(value => ({
            ...value, text: [value.text, item.text].filter(Boolean).join('\n\n'),
          }))}>加入任务目标</button>
        </div>)}</div>
      </details>}
      {!readOnly && sourceEngine && <Check checked={inspect} onChange={setInspect} disabled={!!inspectReason}
        detail={inspectReason ?? '通过交接开启只读会话，可与其他任务并行。'}>只读任务</Check>}
      {readOnly && <Check checked={write} onChange={setWrite} detail="使用已保存的只读产出，开启手动授权的写入会话。">允许写入工作区</Check>}
      {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
      {canResume && !recovering && <SessionContext key={parent.id} runId={parent.id} />}
      {!write && !canResume && <p className="caption">将使用交接摘要和最新项目资料开启新会话。</p>}
    </EditForm>
  </Dialog>
}

function formatContextTokens(tokens: number) {
  if (tokens < 1_000) return String(tokens)
  return `${(tokens / 1_000).toLocaleString('en-US', { maximumFractionDigits: 1, useGrouping: false })}K`
}

function SessionContext({ runId }: { runId: string }) {
  const [usage, setUsage] = useState<SessionContextUsage>()
  useEffect(() => {
    const controller = new AbortController()
    void read<SessionContextUsage>(`/runs/${encodeURIComponent(runId)}/session-context-usage`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setUsage(value) })
      .catch(() => { if (!controller.signal.aborted) setUsage({ source: 'unavailable' }) })
    return () => controller.abort()
  }, [runId])

  const ratio = usage?.source === 'reported' && usage.limit ? usage.used / usage.limit : undefined
  const percent = ratio === undefined ? undefined : Math.min(100, Math.floor(ratio * 100))
  const high = ratio !== undefined && ratio >= 0.85
  let detail = '正在读取用量…'
  if (usage?.source === 'unavailable') detail = '暂无用量记录'
  if (usage?.source === 'estimated') detail = `已记录历史折算约 ${formatContextTokens(usage.used)} tokens · 窗口容量未知`
  if (usage?.source === 'reported') {
    const used = formatContextTokens(usage.used)
    detail = usage.limit ? `最近上报 ${used} / ${formatContextTokens(usage.limit)} tokens` : `最近上报 ${used} tokens · 窗口容量未知`
  }
  return <div className={`continuation-context${high ? ' continuation-context--warning' : ''}`}>
    <div className="continuation-context-heading">
      <strong>当前会话上下文</strong>
      {percent !== undefined && <strong>{percent}%</strong>}
    </div>
    {percent !== undefined && <progress aria-label="当前会话上下文使用比例" value={percent} max={100} />}
    <p className="caption" role="status">
      {detail}
      {high && <span className="continuation-context-warning">
        <TriangleAlert size={15} aria-hidden="true" />上下文余量较少，建议用交接摘要开启新会话。
      </span>}
    </p>
  </div>
}
