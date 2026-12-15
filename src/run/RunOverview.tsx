import { parallelFileWarning } from '../../shared/task-review.ts'
import { read } from '../api.ts'
import { DisclosureSummary } from '../components/ui.tsx'
import type { TaskTrail, TrailItem } from '../../shared/task-trail.ts'
import { Fragment, useEffect, useRef, useState } from 'react'
import { ArrowRight, CircleCheck, FileDiff, FlaskConical } from 'lucide-react'
import type { Acceptance, Run, TestResult } from '../../shared/contracts.ts'
import { proposalBody } from '../../shared/proposal.ts'
import { splitHandoff } from '../../shared/continuations.ts'
import { fileBreakdown, fileCheckIssue, runEvidence } from './run-summary.ts'
import type { StageAttempt, StageEvidence } from './run-summary.ts'

const coverageLabels = {
  workspace: '已核对工作区',
  api: '已核对 API 工具写入',
  legacy: '来自阶段验收记录',
}

function stageLabel(run: Run, row: StageAttempt) {
  return run.templateName ? row.stage.name : '本次执行'
}

function testDetail(result: TestResult) {
  const duration = result.ms < 1000 ? `${result.ms} ms` : `${(result.ms / 1000).toFixed(1)} 秒`
  return [`退出码 ${result.code ?? '—'}`, duration, result.signal].filter(Boolean).join(' · ')
}

function FileSummaryCard({ run, rows, onInspect }: { run: Run; rows: StageEvidence[]; onInspect: (stage: number, tab: 'files') => void }) {
  if (rows.length > 1) {
    const changed = rows.filter(row => row.files.state === 'changed')
    const unavailable = rows.filter(row => row.files.state === 'unavailable')
    if (changed.length) {
      return <article className="run-evidence-card">
        <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">{changed.length} 个阶段有变更</span></header>
        <ul className="run-evidence-list">{changed.map(row => {
          const files = row.files
          if (files.state !== 'changed') return null
          return <li key={row.index}>
            <button type="button" className="run-evidence-row" aria-label={`查看${row.stage.name}的文件变更`}
              onClick={() => onInspect(row.index, 'files')}>
              <span className="run-evidence-row-stage">{row.stage.name}</span>
              <span className="run-evidence-row-value">{files.total} 个文件{parallelFileWarning(row.attempt) && ' · 归属待核对'}</span>
              <ArrowRight size={13} />
            </button>
          </li>
        })}</ul>
        {unavailable.map(row => <p key={row.index} className="run-evidence-meta">{row.stage.name} · {fileCheckIssue(row.attempt.fileChanges?.issue) ?? '未能核对'}</p>)}
      </article>
    }
    if (unavailable.length) {
      return <article className="run-evidence-card">
        <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value is-warn">未核对</span></header>
        {unavailable.map(row => <p key={row.index} className="run-evidence-detail">{row.stage.name} · {fileCheckIssue(row.attempt.fileChanges?.issue) ?? '工作目录未能核对'}</p>)}
      </article>
    }
    if (rows.some(row => row.files.state === 'empty')) {
      return <article className="run-evidence-card">
        <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">无变更</span></header>
        <p className="run-evidence-detail">已核对的阶段都没有发现文件改动。</p>
      </article>
    }
    return <article className="run-evidence-card">
      <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">暂无记录</span></header>
      <p className="run-evidence-detail">各阶段最近一次尝试没有记录文件变更。</p>
    </article>
  }

  // 文件变更是相对每次尝试开始时的差异，因此以最近一次可核对的尝试为准。
  const usable = rows.filter(row => row.files.state === 'changed' || row.files.state === 'empty').at(-1)
  const unavailable = rows.findLast(row => row.files.state === 'unavailable')
  const row = usable ?? unavailable

  if (!row) {
    return <article className="run-evidence-card">
      <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">{rows.length ? '暂无记录' : '尚未执行'}</span></header>
      <p className="run-evidence-detail">{rows.length ? '本次尝试没有记录文件变更。' : '任务开始后可核对文件变更。'}</p>
    </article>
  }

  const files = row.files
  if (files.state === 'changed') {
    const counts = fileBreakdown(files.files)
    const breakdown = [
      counts.added ? `新增 ${counts.added}` : '',
      counts.modified ? `修改 ${counts.modified}` : '',
      counts.deleted ? `删除 ${counts.deleted}` : '',
      counts.unknown ? `变更 ${counts.unknown}` : '',
    ].filter(Boolean).join(' · ')
    return <article className="run-evidence-card">
      <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">{files.total} 个文件</span></header>
      {parallelFileWarning(row.attempt) && <p className="task-execution-warning">{parallelFileWarning(row.attempt)}</p>}
      <p className="run-evidence-detail">{breakdown || '已记录文件变更'}</p>
      <p className="run-evidence-meta">{[coverageLabels[files.coverage], run.templateName && row.stage.name,
        files.total > files.files.length && `仅统计列出的 ${files.files.length} 个`].filter(Boolean).join(' · ')}</p>
      <button type="button" className="run-evidence-action" onClick={() => onInspect(row.index, 'files')}>查看文件变更<ArrowRight size={13} /></button>
    </article>
  }

  if (files.state === 'empty') {
    return <article className="run-evidence-card">
      <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value">无变更</span></header>
      <p className="run-evidence-detail">{coverageLabels[files.coverage]}，没有发现文件改动。</p>
      {run.templateName && <p className="run-evidence-meta">{row.stage.name}</p>}
    </article>
  }

  return <article className="run-evidence-card">
    <header><h4><FileDiff size={15} />文件变更</h4><span className="run-evidence-value is-warn">未核对</span></header>
    <p className="run-evidence-detail">{fileCheckIssue(row.attempt.fileChanges?.issue) ?? '工作目录超出核对范围，或部分文件无法读取。'}</p>
    {run.templateName && <p className="run-evidence-meta">{row.stage.name}</p>}
  </article>
}

function TestSummaryCard({ run, rows, onInspect }: { run: Run; rows: StageEvidence[]; onInspect: (stage: number, tab: 'test') => void }) {
  const results = rows.flatMap(row => row.test.state === 'passed' || row.test.state === 'failed'
    ? [{ row, state: row.test.state, result: row.test.result }]
    : [])

  if (results.length) {
    const latest = results.at(-1)!
    const failed = results.filter(item => item.state === 'failed')
    const value = results.length === 1 ? (latest.state === 'passed' ? '通过' : '未通过')
      : failed.length ? `${failed.length} 项未通过` : '全部通过'
    return <article className="run-evidence-card">
      <header><h4><FlaskConical size={15} />测试结论</h4><span className={`run-evidence-value ${failed.length ? 'is-fail' : 'is-ok'}`}>{value}</span></header>
      {results.length === 1 ? <>
        <p className="run-evidence-detail">{testDetail(latest.result)}</p>
        {run.templateName && <p className="run-evidence-meta">{stageLabel(run, latest.row)}</p>}
        <button type="button" className="run-evidence-action" onClick={() => onInspect(latest.row.index, 'test')}>查看测试结果<ArrowRight size={13} /></button>
      </> : <ul className="run-evidence-list">{results.map(item => <li key={item.row.index}>
        <button type="button" className="run-evidence-row" aria-label={`查看${stageLabel(run, item.row)}的测试结果`}
          onClick={() => onInspect(item.row.index, 'test')}>
          <span className="run-evidence-row-stage">{stageLabel(run, item.row)}</span>
          <span className={`run-evidence-row-value ${item.state === 'passed' ? 'is-ok' : 'is-fail'}`}>{item.state === 'passed' ? '通过' : '未通过'} · {item.result.code ?? '—'}</span>
          <ArrowRight size={13} />
        </button>
      </li>)}</ul>}
    </article>
  }

  const running = rows.some(row => row.test.state === 'running')
  const missing = rows.some(row => row.test.state === 'missing')
  const value = running ? '测试中' : missing ? '未执行' : rows.length ? '未配置' : '尚未执行'
  const detail = running ? '测试命令正在执行，完成后显示结论。'
    : missing ? '测试没有返回结果，可能尚未执行或已中断。'
      : rows.length ? '当前任务没有配置测试命令。' : '任务开始后显示测试结论。'
  return <article className="run-evidence-card">
    <header><h4><FlaskConical size={15} />测试结论</h4><span className={`run-evidence-value${running ? ' is-warn' : ''}`}>{value}</span></header>
    <p className="run-evidence-detail">{detail}</p>
  </article>
}

type Inspect = (stage: number, tab: 'files' | 'test' | 'timeline') => void
const acceptanceLabels: Record<Acceptance['status'], { label: string; tone: string }> = {
  passed: { label: '通过', tone: 'is-ok' },
  failed: { label: '未通过', tone: 'is-fail' },
  blocked: { label: '受阻', tone: 'is-fail' },
  unchecked: { label: '需人工核对', tone: 'is-warn' },
}

function DeliverySummary({ run, rows, onInspect }: { run: Run; rows: StageEvidence[]; onInspect: Inspect }) {
  const latestOutput = rows.findLast(row => row.attempt.output?.trim())
  const output = latestOutput?.attempt.handoff?.changes || proposalBody(latestOutput?.attempt.output) || splitHandoff(latestOutput?.attempt.output ?? '').text
  return <article className="run-evidence-card">
    <header><h4><CircleCheck size={15} />交付与验收</h4></header>
    {latestOutput && output && <div>
      <p className="run-evidence-detail delivery-summary-output">{output.length > 480 ? `${output.slice(0, 480).trimEnd()}…` : output}</p>
      <button type="button" className="run-evidence-action" onClick={() => onInspect(latestOutput.index, 'timeline')}>查看执行输出<ArrowRight size={13} /></button>
    </div>}
    <ul className="run-evidence-list delivery-acceptance-list">
      {run.stages.map((stage, index) => {
        const attempt = run.attempts[index]?.at(-1)
        const acceptance = attempt?.acceptance
        const configured = stage.kind === 'test' || stage.acceptance === 'test' ? '测试命令' : stage.acceptance === 'changes' ? '文件改动' : '人工验收'
        const label = acceptance ? acceptanceLabels[acceptance.status] : undefined
        return <li key={index}>
          <div className="delivery-acceptance-heading">
            <strong>{run.templateName ? `${stage.name} · ${configured}` : configured}</strong>
            <span className={label?.tone}>{label?.label ?? (!attempt ? '尚未执行' : attempt.status === 'running' ? '执行中' : '待核对')}</span>
          </div>
          <p className="run-evidence-meta">{fileCheckIssue(attempt?.fileChanges?.issue) && stage.acceptance === 'changes' && acceptance?.status === 'unchecked'
            ? fileCheckIssue(attempt?.fileChanges?.issue) : acceptance?.message ?? attempt?.error ?? (attempt && attempt.status !== 'running' ? '没有记录验收结论。' : '')}</p>
          {(attempt?.test || attempt?.fileChanges || acceptance?.files?.length) ? <button type="button" className="run-evidence-action"
            onClick={() => onInspect(index, attempt?.test && configured === '测试命令' ? 'test' : 'files')}>查看验收证据<ArrowRight size={13} /></button> : null}
        </li>
      })}
    </ul>
  </article>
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
    <div className="run-overview-section-head">
      <h3>变更与验证</h3>
    </div>
    <BranchHistory key={run.id} run={run} />
    <DeliverySummary run={run} rows={rows} onInspect={onInspect} />
    <div className="run-evidence-summary">
      <FileSummaryCard run={run} rows={rows} onInspect={onInspect} />
      <TestSummaryCard run={run} rows={rows} onInspect={onInspect} />
    </div>
  </section>
}
