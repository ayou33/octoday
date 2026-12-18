import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { approvalLabels } from '../i18n/labels.ts'
import { useState } from 'react'
import type { LaunchCheckResult } from '../../shared/contracts.ts'

import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'
import { pageHash } from '../routes.ts'

const modes = { get agent() { return tr('tasks.develop') }, get ask() { return tr('tasks.ask') }, get plan() { return tr('common.plans') } }

export function LaunchSettingsLinks({ projectId, templateId }: { projectId: string; templateId?: string }) {
  return <div className="action-row" role="group" aria-label={tr('tasks.launchSettings')}>
    <a className="button compact" href={pageHash('projects', projectId)} target="_blank" rel="noopener">{tr('tasks.projectSettings')}</a>
    {templateId && <a className="button compact" href={pageHash('templates', templateId)} target="_blank" rel="noopener">{tr('common.pipelines')}</a>}
    <a className="button compact" href={pageHash('settings')} target="_blank" rel="noopener">{tr('common.enginesApis')}</a>
  </div>
}

export function LaunchCheck({ path, input, quiet }: { path: string; input?: object; quiet?: boolean }) {
  const [result, setResult] = useState<LaunchCheckResult>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)

  async function check() {
    setChecking(true)
    setError('')
    setResult(undefined)
    try { setResult(await request<LaunchCheckResult>(path, 'POST', input, AbortSignal.timeout(45_000))) }
    catch (error) { setError(message(error)) }
    finally { setChecking(false) }
  }

  return <details className={`optional-fields${quiet ? ' optional-fields--quiet' : ''}`}>
    <DisclosureSummary>{tr('tasks.preflightChecks')}{result?.blockers?.length ? tr('tasks.blockedCount', { count: result.blockers.length })
      : result?.warnings.length ? tr('tasks.reviewCount', { count: result.warnings.length }) : ''}</DisclosureSummary>
    <div className="optional-body">
      <p className="caption">{tr('tasks.preflightHint')}</p>
      <div className="action-row">
        <button type="button" className="button compact" disabled={checking} onClick={() => void check()}>
          {checking ? tr('config.checkingProgress') : result ? tr('tasks.checkAgain') : tr('tasks.checkSettings')}
        </button>
      </div>
      <ErrorLine text={error} />
      {result && <div className="launch-check-result" aria-live="polite">
        <p className="mono path">{result.directory}</p>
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
        {!!result.blockers?.length && <div className="error-line" role="alert"><ul>{result.blockers.map(blocker => <li key={serverMessage(blocker)}>{serverMessage(blocker)}</li>)}</ul></div>}
        {!!result.warnings.length && <div className="error-line" role="alert"><ul>{result.warnings.map(warning => <li key={serverMessage(warning)}>{serverMessage(warning)}</li>)}</ul></div>}
        {!!result.checked.length && <p>{tr('tasks.checked')} {result.checked.join('、')}</p>}
        {result.skipped > 0 && <p className="caption">{tr('experiences.another')} {result.skipped} {tr('tasks.fileOrOnlineResourcesUnchecked')}</p>}
      </div>}
    </div>
  </details>
}
