import { parallelFileWarning } from '../../shared/task-review.ts'
import { read } from '../api.ts'
import { DisclosureSummary } from '../components/ui.tsx'
import type { TaskTrail, TrailItem } from '../../shared/task-trail.ts'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowRight, CircleCheck, FileDiff, FlaskConical } from 'lucide-react'
import type { Acceptance, Run } from '../../shared/contracts.ts'
import { fileCheckIssue, runEvidence } from './log/run-summary.ts'
import type { StageEvidence } from './log/run-summary.ts'

type Inspect = (stage: number, tab: 'files' | 'test' | 'timeline') => void

const acceptanceLabels: Record<Acceptance['status'], { label: string; tone: string }> = {
  passed: { label: '通过', tone: 'is-ok' },
  failed: { label: '未通过', tone: 'is-fail' },
  blocked: { label: '受阻', tone: 'is-fail' },
  unchecked: { label: '需人工核对', tone: 'is-warn' },
}

function EvidenceCard({ icon, title, value, valueClass, onActivate, children }: {
  icon: ReactNode; title: string; value?: ReactNode; valueClass?: string
  onActivate?: () => void; children?: ReactNode
}) {
  const clickable = !!onActivate
  const body = <>
    <header><h4>{icon}{title}</h4>{value !== undefined && <span className={`run-evidence-value${valueClass ? ` ${valueClass}` : ''}`}>{value}</span>}</header>
    {children}
  </>
  if (!clickable) return <article className="run-evidence-card">{body}</article>
  return <button type="button" className="run-evidence-card run-evidence-card-action" onClick={onActivate}
    aria-label={`打开${title}`}>{body}</button>
}

function fileMetric(rows: StageEvidence[]) {
  if (rows.length > 1) {
    const changed = rows.filter(row => row.files.state === 'changed')
    const unavailable = rows.filter(row => row.files.state === 'unavailable')
    if (changed.length) {
      const total = changed.reduce((sum, row) => sum + (row.files.state === 'changed' ? row.files.total : 0), 0)
      return {
        value: total ? `${total} 个文件变更` : `${changed.length} 个阶段有变更`,
        stage: changed.at(-1)!.index,
        warn: unavailable.length > 0 || changed.some(row => parallelFileWarning(row.attempt)),
      }
    }
    if (unavailable.length) return { value: '未核对', stage: unavailable.at(-1)!.index, warn: true, valueClass: 'is-warn' as const }
    if (rows.some(row => row.files.state === 'empty')) return { value: '无变更', stage: rows.at(-1)!.index }
    return { value: '暂无记录', stage: rows.at(-1)?.index ?? 0 }
  }
  const usable = rows.filter(row => row.files.state === 'changed' || row.files.state === 'empty').at(-1)
  const unavailable = rows.findLast(row => row.files.state === 'unavailable')
  const row = usable ?? unavailable
  if (!row) return { value: rows.length ? '暂无记录' : '尚未执行', stage: 0 }
  if (row.files.state === 'changed') {
    return {
      value: `${row.files.total} 个文件变更`,
      stage: row.index,
      warn: !!parallelFileWarning(row.attempt),
    }
  }
  if (row.files.state === 'empty') return { value: '无变更', stage: row.index }
  return { value: '未核对', stage: row.index, warn: true, valueClass: 'is-warn' as const }
}

function testMetric(rows: StageEvidence[]) {
  const results = rows.flatMap(row => row.test.state === 'passed' || row.test.state === 'failed'
    ? [{ row, state: row.test.state }] : [])
  if (results.length) {
    const latest = results.at(-1)!
    const failed = results.filter(item => item.state === 'failed')
    return {
      value: results.length === 1 ? (latest.state === 'passed' ? '通过' : '未通过')
        : failed.length ? `${failed.length} 项未通过` : '全部通过',
      valueClass: (failed.length ? 'is-fail' : 'is-ok') as 'is-fail' | 'is-ok',
      stage: latest.row.index,
    }
  }
  const running = rows.some(row => row.test.state === 'running')
  const missing = rows.some(row => row.test.state === 'missing')
  const stage = rows.find(row => row.test.state !== 'not-configured')?.index
    ?? rows.at(-1)?.index ?? 0
  if (running) return { value: '测试中', stage, valueClass: 'is-warn' as const }
  if (missing) return { value: '未执行', stage }
  if (rows.length) return { value: '测试未配置', stage }
  return { value: '尚未执行', stage: 0 }
}

function FileSummaryCard({ rows, onInspect }: { rows: StageEvidence[]; onInspect: (stage: number, tab: 'files') => void }) {
  const metric = fileMetric(rows)
  return <EvidenceCard icon={<FileDiff size={15} />} title="文件变更" value={metric.value}
    valueClass={metric.valueClass} onActivate={() => onInspect(metric.stage, 'files')}>
    {metric.warn && <p className="run-evidence-meta">有待核对或未能完整核对的阶段</p>}
  </EvidenceCard>
}

function TestSummaryCard({ rows, onInspect }: { rows: StageEvidence[]; onInspect: (stage: number, tab: 'test') => void }) {
  const metric = testMetric(rows)
  const openable = rows.some(row => row.test.state !== 'not-configured') || !rows.length
  return <EvidenceCard icon={<FlaskConical size={15} />} title="测试结论" value={metric.value}
    valueClass={metric.valueClass} onActivate={openable ? () => onInspect(metric.stage, 'test') : undefined} />
}

function StageDeliverySummary({ run, onInspect }: { run: Run; onInspect: Inspect }) {
  const stages = run.stages.map((stage, index) => {
    const attempt = run.attempts[index]?.at(-1)
    const acceptance = attempt?.acceptance
    const configured = stage.kind === 'test' || stage.acceptance === 'test' ? '测试命令'
      : stage.acceptance === 'changes' ? '文件改动' : '人工验收'
    const label = acceptance ? acceptanceLabels[acceptance.status] : undefined
    const status = label?.label ?? (!attempt ? '尚未执行' : attempt.status === 'running' ? '执行中' : '待核对')
    const tone = label?.tone
    const issue = fileCheckIssue(attempt?.fileChanges?.issue) && stage.acceptance === 'changes' && acceptance?.status === 'unchecked'
      ? fileCheckIssue(attempt?.fileChanges?.issue) : undefined
    const target = attempt?.test && configured === '测试命令' ? 'test' as const
      : (attempt?.fileChanges || acceptance?.files?.length) ? 'files' as const : undefined
    return { index, stage, configured, status, tone, issue, message: acceptance?.message ?? attempt?.error, target }
  })
  const headline = stages.find(item => item.tone === 'is-fail')?.status
    ?? stages.find(item => item.tone === 'is-warn')?.status
    ?? stages.find(item => item.tone === 'is-ok')?.status
    ?? stages[0]?.status
  return <EvidenceCard icon={<CircleCheck size={15} />} title="交付与验收" value={headline}
    valueClass={stages.find(item => item.tone === 'is-fail')?.tone
      ?? stages.find(item => item.tone === 'is-warn')?.tone
      ?? stages.find(item => item.tone === 'is-ok')?.tone}>
    <ul className="run-evidence-list delivery-acceptance-list delivery-acceptance-compact">
      {stages.map(item => {
        const open = item.target ? () => onInspect(item.index, item.target!) : undefined
        return <li key={item.index}>
          {open ? <button type="button" className="run-evidence-row" onClick={open}
            aria-label={`打开${run.templateName ? item.stage.name : item.configured}的验收证据`}>
            <span className="run-evidence-row-stage">{run.templateName ? `${item.stage.name} · ${item.configured}` : item.configured}</span>
            <span className={`run-evidence-row-value ${item.tone ?? ''}`}>{item.status}</span>
            <ArrowRight size={13} />
          </button> : <div className="delivery-acceptance-heading">
            <strong>{run.templateName ? `${item.stage.name} · ${item.configured}` : item.configured}</strong>
            <span className={item.tone}>{item.status}</span>
          </div>}
          {(item.issue || item.message) && <p className="run-evidence-meta">{item.issue ?? item.message}</p>}
        </li>
      })}
    </ul>
  </EvidenceCard>
}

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
  if (!groups.size) return <p className="caption">暂无可追溯的记录</p>
  return <>{Array.from(groups, ([runId, rows]) => {
    const current = runId === currentId
    const goal = rows.find(row => row.label === '任务目标')
    const records = rows.filter(row => row !== goal)
    return <section className="trail-group" key={runId}>
      <div className="trail-heading">
        <strong>{current ? '当前任务' : '历史任务'}</strong>
        {!current && <a href={'#/runs/' + encodeURIComponent(runId)}>查看任务<ArrowRight size={13} /></a>}
      </div>
      {goal && <p className="trail-goal">{goal.text}</p>}
      {!!records.length && <dl>{records.map((item, index) =>
        <div key={index} data-kind={item.label}>
          <dt>{item.label}</dt>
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
    <DisclosureSummary>当前分支的任务状态与决定</DisclosureSummary>
    <div className="trail-body">
      <p className="caption">按任务从新到旧排列，要求以最新确认为准。Agent 自报与人工验收分开记录。</p>
      {failed ? <p role="alert">无法读取，收起后重新展开可重试。</p> : !trail ? <p role="status">正在整理…</p> : <>
        <TrailGroups trail={trail} currentId={run.id} />
        {trail.truncated && <p className="caption">仅展示可追溯的近期记录。</p>}
      </>}
    </div>
  </details>
}

export function RunOverview({ run, onInspect, focus }: { run: Run; onInspect: Inspect; focus?: boolean }) {
  const rows = runEvidence(run)
  const region = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focus) return
    region.current?.scrollIntoView({ block: 'nearest' })
    region.current?.focus({ preventScroll: true })
  }, [focus])
  return <section ref={region} tabIndex={-1} className="run-overview" aria-label="变更与验证">
    <BranchHistory key={run.id} run={run} />
    <div className="run-evidence-summary">
      <StageDeliverySummary run={run} onInspect={onInspect} />
      <FileSummaryCard rows={rows} onInspect={onInspect} />
      <TestSummaryCard rows={rows} onInspect={onInspect} />
    </div>
  </section>
}
