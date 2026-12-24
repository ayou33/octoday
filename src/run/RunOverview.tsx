import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { parallelFileWarning } from '../../shared/task-review.ts'
import { read } from '../api.ts'
import { DisclosureSummary } from '../components/ui.tsx'
import type { TaskTrail, TrailItem } from '../../shared/task-trail.ts'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowRight, CircleCheck, FileDiff, FlaskConical } from 'lucide-react'
import type { Acceptance, Run } from '../../shared/contracts.ts'
import { fileBreakdown, fileCheckIssue, runEvidence } from './log/run-summary.ts'
import { fileChangeLabels, knownKinds } from './FileChanges.tsx'
import type { StageEvidence } from './log/run-summary.ts'

type Inspect = (stage: number, tab: 'files' | 'test' | 'timeline') => void

const acceptanceLabels: Record<Acceptance['status'], { label: string; tone: string }> = {
  passed: { get label() { return tr('labels.passed') }, tone: 'is-ok' },
  failed: { get label() { return tr('labels.failed') }, tone: 'is-fail' },
  blocked: { get label() { return tr('run.blocked') }, tone: 'is-fail' },
  unchecked: { get label() { return tr('run.manualCheckNeeded') }, tone: 'is-warn' },
}

function EvidenceCard({ icon, title, value, valueClass, onActivate, children }: {
  icon: ReactNode; title: string; value?: ReactNode; valueClass?: string
  onActivate?: () => void; children?: ReactNode
}) {
  const clickable = !!onActivate
  const body = <>
    <header><h4>{icon}{title}</h4>{value !== undefined && <span className={`status run-evidence-value${valueClass ? ` ${valueClass}` : ''}`}>{value}</span>}
      {clickable && <ArrowRight size={14} className="run-evidence-card-arrow" aria-hidden="true" />}</header>
    {children}
  </>
  if (!clickable) return <article className="run-evidence-card">{body}</article>
  return <button type="button" className="run-evidence-card run-evidence-card-action" onClick={onActivate}
    aria-label={tr('run.openItem', { name: title })}>{body}</button>
}

function fileMetric(rows: StageEvidence[]) {
  if (rows.length > 1) {
    const changed = rows.filter(row => row.files.state === 'changed')
    const unavailable = rows.filter(row => row.files.state === 'unavailable')
    if (changed.length) {
      const total = changed.reduce((sum, row) => sum + (row.files.state === 'changed' ? row.files.total : 0), 0)
      return {
        value: total ? tr('run.changedFiles', { count: total }) : tr('run.changedStages', { count: changed.length }),
        stage: changed.at(-1)!.index,
        warn: unavailable.length > 0 || changed.some(row => parallelFileWarning(row.attempt)),
      }
    }
    if (unavailable.length) return { value: tr('run.unchecked'), stage: unavailable.at(-1)!.index, warn: true, valueClass: 'is-warn' as const }
    if (rows.some(row => row.files.state === 'empty')) return { value: tr('run.noChanges'), stage: rows.at(-1)!.index }
    return { value: tr('run.noRecords'), stage: rows.at(-1)?.index ?? 0 }
  }
  const usable = rows.filter(row => row.files.state === 'changed' || row.files.state === 'empty').at(-1)
  const unavailable = rows.findLast(row => row.files.state === 'unavailable')
  const row = usable ?? unavailable
  if (!row) return { value: rows.length ? tr('run.noRecords') : tr('common.notRun'), stage: 0 }
  if (row.files.state === 'changed') {
    return {
      value: tr('run.changedFiles', { count: row.files.total }),
      stage: row.index,
      warn: !!parallelFileWarning(row.attempt),
    }
  }
  if (row.files.state === 'empty') return { value: tr('run.noChanges'), stage: row.index }
  return { value: tr('run.unchecked'), stage: row.index, warn: true, valueClass: 'is-warn' as const }
}

function testMetric(rows: StageEvidence[]) {
  const results = rows.flatMap(row => row.test.state === 'passed' || row.test.state === 'failed'
    ? [{ row, state: row.test.state }] : [])
  if (results.length) {
    const latest = results.at(-1)!
    const failed = results.filter(item => item.state === 'failed')
    return {
      value: results.length === 1 ? (latest.state === 'passed' ? tr('labels.passed') : tr('labels.failed'))
        : failed.length ? tr('run.failedCount', { count: failed.length }) : tr('run.allPassed'),
      valueClass: (failed.length ? 'is-fail' : 'is-ok') as 'is-fail' | 'is-ok',
      stage: latest.row.index,
    }
  }
  const running = rows.some(row => row.test.state === 'running')
  const missing = rows.some(row => row.test.state === 'missing')
  const stage = rows.find(row => row.test.state !== 'not-configured')?.index
    ?? rows.at(-1)?.index ?? 0
  if (running) return { value: tr('run.testing'), stage, valueClass: 'is-warn' as const }
  if (missing) return { value: tr('run.notRun'), stage }
  if (rows.length) return { value: tr('run.testsNotConfigured'), stage }
  return { value: tr('common.notRun'), stage: 0 }
}

const previewFileCount = 3

function fileHint(rows: StageEvidence[]) {
  const unavailable = rows.findLast(row => row.files.state === 'unavailable')
  if (unavailable) return fileCheckIssue(unavailable.attempt.fileChanges?.issue) ?? tr('run.someFilesMayBeOutsideThe')
  if (rows.some(row => row.files.state === 'empty')) return tr('run.noChangesYet')
  if (!rows.length || rows.some(row => row.attempt.status === 'running')) return tr('run.changesAreRecordedAtCompletion')
  return tr('run.noChangesRecordedForThisAttempt')
}

function FilePreviewList({ rows }: { rows: StageEvidence[] }) {
  const changed = rows.flatMap(row => row.files.state === 'changed' ? [row.files] : [])
  const files = [...new Map(changed.flatMap(row => row.files).map(file => [file.path, file])).values()]
  if (!files.length) return <p className="run-evidence-meta">{fileHint(rows)}</p>
  const total = Math.max(files.length, changed.reduce((sum, row) => sum + row.total, 0))
  const counts = changed.every(row => row.total === row.files.length) ? fileBreakdown(files) : undefined
  const shown = files.slice(0, previewFileCount)
  return <>
    {counts && <div className="file-change-counts">{knownKinds.filter(kind => counts[kind] > 0).map(kind =>
      <span className={`status file-change-kind ${kind}`} key={kind}>{fileChangeLabels[kind]} {counts[kind]}</span>)}</div>}
    <ul className="run-evidence-files">{shown.map(({ path }) =>
      <li key={path} title={path}><code>{path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)}</code></li>)}</ul>
    {total > shown.length && <p className="run-evidence-meta">{tr('run.moreFiles', { count: total - shown.length })}</p>}
  </>
}

function FileSummaryCard({ rows, onInspect }: { rows: StageEvidence[]; onInspect: (stage: number, tab: 'files') => void }) {
  const metric = fileMetric(rows)
  return <EvidenceCard icon={<FileDiff size={15} />} title={tr('run.fileChanges')} value={metric.value}
    valueClass={metric.valueClass} onActivate={() => onInspect(metric.stage, 'files')}>
    <FilePreviewList rows={rows} />
    {metric.warn && <p className="run-evidence-meta">{tr('run.someStagesNeedReviewOrCould')}</p>}
  </EvidenceCard>
}

function TestSummaryCard({ rows, onInspect }: { rows: StageEvidence[]; onInspect: (stage: number, tab: 'test') => void }) {
  const metric = testMetric(rows)
  const openable = rows.some(row => row.test.state !== 'not-configured') || !rows.length
  return <EvidenceCard icon={<FlaskConical size={15} />} title={tr('run.testOutcome')} value={metric.value}
    valueClass={metric.valueClass} onActivate={openable ? () => onInspect(metric.stage, 'test') : undefined} />
}

function StageDeliverySummary({ run, onInspect, schedule }: { run: Run; onInspect: Inspect; schedule?: ReactNode }) {
  const stages = run.stages.map((stage, index) => {
    const attempt = run.attempts[index]?.at(-1)
    const acceptance = attempt?.acceptance
    const checksTests = stage.kind === 'test' || stage.acceptance === 'test'
    const configured = checksTests ? tr('projects.testCommand')
      : stage.acceptance === 'changes' ? tr('run.fileReview') : tr('run.manualReview')
    const label = acceptance ? acceptanceLabels[acceptance.status] : undefined
    const status = label?.label ?? (!attempt ? tr('common.notRun') : attempt.status === 'running' ? tr('common.running') : tr('run.needsReview'))
    const tone = label?.tone
    const issue = fileCheckIssue(attempt?.fileChanges?.issue) && stage.acceptance === 'changes' && acceptance?.status === 'unchecked'
      ? fileCheckIssue(attempt?.fileChanges?.issue) : undefined
    const target = attempt?.test && checksTests ? 'test' as const
      : (attempt?.fileChanges || acceptance?.files?.length) ? 'files' as const : undefined
    return { index, stage, configured, status, tone, issue, message: acceptance?.message ?? attempt?.error, target }
  })
  const headline = stages.find(item => item.tone === 'is-fail')?.status
    ?? stages.find(item => item.tone === 'is-warn')?.status
    ?? stages.find(item => item.tone === 'is-ok')?.status
    ?? stages[0]?.status
  return <EvidenceCard icon={<CircleCheck size={15} />} title={tr('run.deliveryAndReview')} value={headline}
    valueClass={stages.find(item => item.tone === 'is-fail')?.tone
      ?? stages.find(item => item.tone === 'is-warn')?.tone
      ?? stages.find(item => item.tone === 'is-ok')?.tone}>
    {schedule && <div className="delivery-schedule">{schedule}</div>}
    <ul className="run-evidence-list delivery-acceptance-list delivery-acceptance-compact">
      {stages.map(item => {
        const open = item.target ? () => onInspect(item.index, item.target!) : undefined
        return <li key={item.index}>
          {open ? <button type="button" className="run-evidence-row" onClick={open}
            aria-label={tr('run.viewEvidence', { name: run.templateName ? item.stage.name : item.configured })}>
            <span className="run-evidence-row-stage">{run.templateName ? `${item.stage.name} · ${item.configured}` : item.configured}</span>
            <span className={`run-evidence-row-value ${item.tone ?? ''}`}>{item.status}</span>
            <ArrowRight size={13} />
          </button> : <div className="delivery-acceptance-heading">
            <strong>{run.templateName ? `${item.stage.name} · ${item.configured}` : item.configured}</strong>
            <span className={item.tone}>{item.status}</span>
          </div>}
          {(item.issue || item.message) && <p className="run-evidence-meta">{serverMessage(item.issue ?? item.message ?? '')}</p>}
        </li>
      })}
    </ul>
  </EvidenceCard>
}

const trailLabels = {
  '任务目标': 'tasks.taskGoal', '用户约束': 'run.userConstraints', '用户补充': 'run.userFollowup',
  '用户决定': 'run.userDecision', 'Agent 报告': 'run.agentReport', 'Agent 记录的约束': 'run.recordedConstraints',
  '待核对': 'run.needsReview', 'Agent 自报验证': 'experiences.agentReported', '测试结果': 'run.testResults',
  '人工验收': 'run.manualReview', '关联文件': 'run.linkedFiles',
} as const

function TrailContent({ label, text }: TrailItem) {
  if (label === '关联文件') {
    return <ul className="trail-files">{text.split(/[、\n]+/).map(path => path.trim()).filter(Boolean)
      .map((path, index) => <li key={index}><code>{path.split(/(?<=[/\\])/).map((part, i) =>
        <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</code></li>)}</ul>
  }
  return <span>{text}</span>
}

function TrailGroups({ trail, currentId }: { trail: TaskTrail; currentId: string }) {
  const groups = new Map<string, TrailItem[]>()
  for (const item of trail.items) {
    const rows = groups.get(item.runId) ?? []
    rows.push(item)
    groups.set(item.runId, rows)
  }
  if (!groups.size) return <p className="caption">{tr('run.noTraceableRecords')}</p>
  return <>{Array.from(groups, ([runId, rows]) => {
    const current = runId === currentId
    const goal = rows.find(row => row.label === '任务目标')
    const records = rows.filter(row => row !== goal)
    return <section className="trail-group" key={runId}>
      <div className="trail-heading">
        <strong>{current ? tr('run.currentTask') : tr('projects.pastTasks')}</strong>
        {!current && <a href={'#/runs/' + encodeURIComponent(runId)}>{tr('run.viewTask')}<ArrowRight size={13} /></a>}
      </div>
      {goal && <p className="trail-goal">{goal.text}</p>}
      {!!records.length && <dl>{records.map((item, index) =>
        <div key={index} data-kind={item.label}>
          <dt>{tr(trailLabels[item.label])}</dt>
          <dd><TrailContent {...item} /></dd>
        </div>)}</dl>}
    </section>
  })}</>
}

function BranchHistory({ run }: { run: Run }) {
  const [open, setOpen] = useState(false)
  const [trail, setTrail] = useState<TaskTrail>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setFailed(false)
    read<TaskTrail>('/runs/' + encodeURIComponent(run.id) + '/task-trail', controller.signal)
      .then(value => { if (!controller.signal.aborted) setTrail(value) })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [open, run.id, run.revision])
  return <details className="branch-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('run.branchStatusAndDecisions')}</DisclosureSummary>
    <div className="trail-body">
      <p className="caption">{tr('run.trailOrderHint')}</p>
      {failed ? <p role="alert">{tr('run.couldNotLoadCollapseAndReopen')}</p> : !trail ? <p role="status">{tr('run.preparing')}</p> : <>
        <TrailGroups trail={trail} currentId={run.id} />
        {trail.truncated && <p className="caption">{tr('run.recentTraceableRecordsOnly')}</p>}
      </>}
    </div>
  </details>
}

export function RunOverview({ run, onInspect, focus, schedule }: { run: Run; onInspect: Inspect; focus?: boolean; schedule?: ReactNode }) {
  const rows = runEvidence(run)
  const region = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focus) return
    region.current?.scrollIntoView({ block: 'nearest' })
    region.current?.focus({ preventScroll: true })
  }, [focus])
  return <section ref={region} tabIndex={-1} className="run-overview" aria-label={tr('run.changesAndVerification')}>
    <BranchHistory key={run.id} run={run} />
    <div className="run-evidence-summary">
      <StageDeliverySummary run={run} onInspect={onInspect} schedule={schedule} />
      <FileSummaryCard rows={rows} onInspect={onInspect} />
      <TestSummaryCard rows={rows} onInspect={onInspect} />
    </div>
  </section>
}
