import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { approvalLabels } from '../i18n/labels.ts'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LaunchCheckResult } from '../../shared/contracts.ts'

import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, ExternalLink, message } from '../components/ui.tsx'
import { pageHash } from '../routes.ts'

const modes = { get agent() { return tr('tasks.develop') }, get ask() { return tr('tasks.ask') }, get plan() { return tr('common.plans') } }

export function LaunchSettingsLinks({ projectId, templateId }: { projectId: string; templateId?: string }) {
  return <div className="action-row" role="group" aria-label={tr('tasks.launchSettings')}>
    <ExternalLink className="button compact" href={pageHash('projects', projectId)}>{tr('tasks.projectSettings')}</ExternalLink>
    {templateId && <ExternalLink className="button compact" href={pageHash('templates', templateId)}>{tr('common.pipelines')}</ExternalLink>}
    <ExternalLink className="button compact" href={pageHash('settings')}>{tr('common.enginesApis')}</ExternalLink>
  </div>
}

type LaunchCheckState = { key: string; checking?: boolean; result?: LaunchCheckResult; error?: string }

export function LaunchCheck({ path, input, quiet, actions, notes }: { notes?: ReactNode[]; path: string; input?: object; quiet?: boolean; actions?: ReactNode }) {
  const key = JSON.stringify(input ?? {})
  const [state, setState] = useState<LaunchCheckState>()
  const latestKey = useRef(key)
  latestKey.current = key
  const current = state?.key === key ? state : undefined
  const checking = !!current?.checking
  const result = current?.result
  const error = current?.error ?? ''

  async function check() {
    const requestKey = key
    setState(previous => ({ key: requestKey, checking: true, result: previous?.key === requestKey ? previous.result : undefined }))
    try {
      const result = await request<LaunchCheckResult>(path, 'POST', input, AbortSignal.timeout(45_000))
      if (latestKey.current !== requestKey) return
      setState(previous => previous?.key === requestKey && previous.checking ? { key: requestKey, result } : previous)
    } catch (error) {
      if (latestKey.current !== requestKey) return
      setState(previous => previous?.key === requestKey && previous.checking
        ? { key: requestKey, result: previous.result, error: message(error) } : previous)
    }
  }

  const blockers = result?.blockers ?? []
  const warnings = result?.warnings ?? []
  const summary = checking ? tr('tasks.launchChecking')
    : error ? tr('tasks.launchFailed')
      : blockers.length ? tr('tasks.blockedCount', { count: blockers.length })
        : warnings.length ? tr('tasks.launchWarningCount', { count: warnings.length })
          : result ? tr('tasks.launchReady') : ''

  return <details className={`optional-fields${quiet ? ' optional-fields--quiet' : ''}`}>
    <DisclosureSummary>{tr('tasks.preflightChecks')}{summary}{!!notes?.length && tr('tasks.prepCount', { count: notes.length })}</DisclosureSummary>
    <div className="optional-body">
      {notes}
      <p className="caption">{tr('tasks.preflightHint')}</p>
      <div className="action-row">
        <button type="button" className="button compact" disabled={checking} aria-busy={checking || undefined} onClick={() => void check()}>
          {checking ? tr('config.checkingProgress') : result || error ? tr('tasks.checkAgain') : tr('tasks.checkSettings')}
        </button>
      </div>
      <ErrorLine text={error} />
      {result && <div className="launch-check-result" aria-live="polite" aria-busy={checking || undefined}>
        <p className="mono path">{result.directory}</p>
        {!!blockers.length && <div className="error-line" role="alert"><ul>{blockers.map(blocker => <li key={serverMessage(blocker)}>{serverMessage(blocker)}</li>)}</ul></div>}
        {!!blockers.length && actions}
        {!!warnings.length && <div className="task-execution-warning launch-check-warnings" role="status">
          <strong>{tr('tasks.launchWarningsTitle')}</strong>
          <ul>{warnings.map(warning => <li key={serverMessage(warning)}>{serverMessage(warning)}</li>)}</ul>
        </div>}
        {!blockers.length && !warnings.length && <p className="caption" role="status">{tr('tasks.launchReadyDetail')}</p>}
        {!!result.guidance?.length && <div className="knowledge-item">
          <strong>{tr('tasks.suggestionsForSimilarTasks')}</strong>
          {result.guidance.map(note => <p key={note}>{note}</p>)}
          <small>{tr('tasks.forReviewOnlySuggestionsDoNot')}</small>
        </div>}
        <ul>{result.stages.map((stage, index) => <li key={index}>
          <strong>{stage.name}</strong>
          <p>{[stage.executor, stage.mode !== undefined && modes[stage.mode], stage.approval && approvalLabels[stage.approval], stage.acceptance && serverMessage(stage.acceptance)].filter(Boolean).join(' · ')}</p>
          {stage.apiScope && <p className="caption">{tr('tasks.resourcesInitial')} {stage.apiScope.automatic} {tr('tasks.onDemandCount')} {stage.apiScope.onDemand} {tr('tasks.excludedCount')} {stage.apiScope.excluded}</p>}
          {stage.test && <p className="mono path">{stage.test}</p>}
        </li>)}</ul>
        {!!result.checked.length && <p>{tr('tasks.checked')} {result.checked.join('、')}</p>}
        {result.skipped > 0 && <p className="caption">{tr('experiences.another')} {result.skipped} {tr('tasks.fileOrOnlineResourcesUnchecked')}</p>}
      </div>}
    </div>
  </details>
}
