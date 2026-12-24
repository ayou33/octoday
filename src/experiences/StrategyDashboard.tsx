import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { RotateCcw, Undo2 } from 'lucide-react'
import type { StrategyReport, StrategyRow, StrategySetting } from '../../shared/task-quality.ts'
import { displayTaskType } from '../components/ui.tsx'
import { request } from '../api.ts'
import { ConfirmDialog, DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'
import { pageHash } from '../routes.ts'

const modes = { get baseline() { return tr('experiences.baseline') }, get adaptive() { return tr('experiences.adaptive') } }
const dimensions = { get mode() { return tr('experiences.ranking') }, get engine() { return tr('experiences.executorAndModel') }, get prompt() { return tr('experiences.mainPromptVersion') } }

function label(row: StrategyRow) {
  if (row.dimension === 'mode') return row.label === 'adaptive' ? modes.adaptive : modes.baseline
  if (row.dimension !== 'prompt') return row.label
  return row.label.replace(/^task-fresh /, tr('experiences.newSession') + ' ').replace(/^task-resume /, tr('experiences.resumedSession') + ' ').replace(/^task-test /, tr('experiences.testAnalysis') + ' ')
}

function rate(n: number, total: number) {
  return total ? Math.round(n * 100 / total) + '%（' + n + ' / ' + total + '）' : tr('experiences.noSamples')
}

export function StrategyDashboard({ projectId, data, changed }: {
  projectId: string; data: StrategyReport; changed: (setting: StrategySetting) => void
}) {
  const [dimension, choose] = useState<StrategyRow['dimension']>('mode')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const { paired, setting, comparisons } = data
  const rows = data.groups.filter(row => row.dimension === dimension)
  const next = setting.mode === 'adaptive' ? 'baseline' : 'adaptive'
  const actionLabel = next === 'baseline' ? tr('experiences.revertToBaseline') : tr('experiences.restoreAdaptiveRanking')
  async function switchMode() {
    setConfirming(false)
    setBusy(true)
    setError('')
    try {
      changed(await request<StrategySetting>('/task-quality/strategy', 'PUT', { projectId, mode: next, revision: setting.revision }))
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  return <>
  <details className="quality-notes">
    <DisclosureSummary>{tr('experiences.rankingAndRollbackCurrent')}{modes[setting.mode]}</DisclosureSummary>
    <div className="strategy-dashboard">
      <section className="strategy-section">
        <div className="strategy-mode-bar">
          <strong role="status">{tr('experiences.allProjects')} {modes[setting.mode]}</strong>
          <button type="button" className="button compact strategy-mode-action" disabled={busy} onClick={() => setConfirming(true)}>
            {next === 'baseline'
              ? <><Undo2 size={14} aria-hidden="true" />{tr('experiences.revertToBaseline')}</>
              : <><RotateCcw size={14} aria-hidden="true" />{tr('experiences.restoreAdaptiveRanking')}</>}
          </button>
        </div>
        <p>{tr('experiences.adaptiveRankingUsesPastReadsAnd')}</p>
        <ErrorLine text={error} />
      </section>
      <section className="strategy-section">
        <h4>{tr('experiences.firstReviewTrend')}</h4>
        <div className="strategy-windows">
          {data.trend.map((window, i) => <div key={i}>
            <b>{i ? tr('experiences.earlier') : tr('experiences.recent')} {window.chains} {tr('experiences.reviewedTaskChains')}</b>
            <div>{tr('experiences.firstPass')} {rate(window.passed, window.first)}</div>
            <div>{tr('experiences.recurringIssues')} {window.repeated} {tr('experiences.chainsKnownCause')} {window.classified} {tr('experiences.chains')}</div>
          </div>)}
        </div>
        <p className="caption">{tr('experiences.groupedByOriginalCreationTimeUp')}</p>
      </section>
      <section className="strategy-section">
        <h4>{tr('experiences.compareRankingsForTheSameTask')}</h4>
        <p>{paired.attempts ? <>{tr('experiences.total')} {paired.attempts} {tr('experiences.attemptsTopFiveChanged')} {paired.changed} {tr('experiences.timesOf')} {paired.reads} {tr('experiences.rankingComparisonBaseline')} {paired.baseline} {tr('experiences.adaptiveMatched')} {paired.adaptive} {tr('experiences.gained')} {paired.gained} {tr('experiences.lost')} {paired.lost} {tr('experiences.resourceCountEnd')}</>
          : tr('experiences.rankingSampleRequired')}</p>
      </section>
      <section className="strategy-section">
        <div className="strategy-section-head">
          <h4>{tr('experiences.groupByConfiguration')}</h4>
          <div className="history-switch" role="group" aria-label={tr('experiences.dimension')}>
            {Object.entries(dimensions).map(([key, name]) =>
              <button key={key} type="button" className="button compact" aria-pressed={dimension === key}
                onClick={() => choose(key as StrategyRow['dimension'])}>{name}</button>)}
          </div>
        </div>
        {rows.length ? <div className="strategy-groups">{rows.map(row =>
          <div key={JSON.stringify([row.type, row.label])}>
            <strong>{label(row)}</strong>
            <small>{row.type ? displayTaskType(row.type) : tr('experiences.typeUnknown')} · {row.chains} {tr('experiences.groupChains')} {row.tasks} {tr('experiences.tasksFirstPass')} {rate(row.passed, row.first)} {tr('experiences.retries')} {row.retries} {tr('experiences.times')}</small>
          </div>)}</div> : <p>{tr('experiences.noRecordsToGroup')}</p>}
        <p className="caption">{tr('experiences.groupExclusions')}</p>
        {!!comparisons.length && <details>
          <summary>{tr('experiences.typeChangesInOfflineReplay')} {comparisons.length}</summary>
          <div className="strategy-groups">{comparisons.map(item => <div key={item.id}>
            <a href={pageHash('runs', item.id)}>{item.title}</a>
            <small>{item.oldType ? displayTaskType(item.oldType) : tr('experiences.unclassified')} → {item.newType ? displayTaskType(item.newType) : tr('experiences.unclassified')}
              {item.expected && ' ' + tr('experiences.assigned') + displayTaskType(item.expected)}</small>
          </div>)}</div>
        </details>}
      </section>
    </div>
  </details>
  {confirming && <ConfirmDialog title={actionLabel} description={tr('experiences.allProjectIterationsWillUse') + modes[next] + tr('experiences.fromTheNextLocalPromptOnward')}
    confirmLabel={actionLabel} danger={false} busy={busy}
    onClose={() => { if (!busy) setConfirming(false) }} onConfirm={() => void switchMode()} />}
  </>
}
