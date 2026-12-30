import { tr } from '../i18n/index.ts'
import { experienceStatusLabels } from '../i18n/labels.ts'
import type { RememberResult } from '../../shared/project-experiences.ts'
import { pageHash } from '../routes.ts'

export function memoryEntryHref(entry: RememberResult['entry']) {
  const params = new URLSearchParams({ status: entry.status, item: entry.id })
  return `${pageHash('experiences', entry.projectId)}?${params}`
}

export function memoryTiming(entry: RememberResult['entry']) {
  return entry.status === 'pending' ? tr('experiences.effectiveAfterReview') : tr('experiences.effectiveImmediately')
}

export function MemoryReceipt({ result, projectName, iterationName, sourceHref }: {
  result: RememberResult; projectName?: string; iterationName?: string; sourceHref?: string
}) {
  const entry = result.entry
  const scope = entry.scope === 'iteration'
    ? (iterationName ? tr('experiences.scopeIterationNamed', { name: iterationName }) : tr('experiences.iterationScopeLabel'))
    : (projectName ? tr('experiences.scopeProjectNamed', { name: projectName }) : tr('experiences.projectScopeLabel'))
  return <p role="status" className="caption memory-receipt">
    <span>{tr('experiences.savedToEntry', { scope })} · {experienceStatusLabels[entry.status]} · {memoryTiming(entry)}</span>
    {' '}<a href={memoryEntryHref(entry)}>{tr('experiences.viewSavedEntry')}</a>
    {sourceHref && <> · <a href={sourceHref}>{tr('experiences.viewSourceLink')}</a></>}
  </p>
}
