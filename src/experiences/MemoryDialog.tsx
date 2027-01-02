import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { knowledgeLabels } from '../i18n/labels.ts'
import { useRef, useState } from 'react'
import type { Project } from '../../shared/contracts.ts'
import type { ExperienceEntryRef, ProjectExperience, RememberResult } from '../../shared/project-experiences.ts'
import { experienceTextLimit } from '../../shared/project-experiences.ts'
import { RequestError, request } from '../api.ts'
import { Dialog, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'
import { memoryEntryHref } from './MemoryReceipt.tsx'

export type MemorySource = {
  runId: string; turnId: string; field: 'input' | 'reply' | 'supplement'; supplement?: number; text: string; hasIteration: boolean
  title?: string; attempt?: number; turn?: number
}

const rememberTimeout = 8_000

function existingEntry(data: Record<string, unknown>, projectId: string): ExperienceEntryRef | undefined {
  const value = data.existing
  if (!value || typeof value !== 'object') return undefined
  const entry = value as Partial<ExperienceEntryRef>
  if (typeof entry.id !== 'string' || entry.projectId !== projectId || typeof entry.revision !== 'number'
    || !entry.status || !['project', 'iteration', 'global'].includes(entry.scope ?? '')) return undefined
  return entry as ExperienceEntryRef
}

export function MemoryDialog({ source, projects, initialProject, projectName, iterationName, sourceProjectId, sourceIterationId, close, saved }: {
  source?: MemorySource; projects?: Project[]; initialProject?: string; projectName?: string; iterationName?: string
  sourceProjectId?: string; sourceIterationId?: string; close: () => void; saved: (result: RememberResult) => void
}) {
  const [projectId, setProjectId] = useState(initialProject ?? '')
  const [iteration, setIteration] = useState(false)
  const [knowledge, setKnowledge] = useState(source ? 'decision' : 'practice')
  const [text, setText] = useState(source?.text.trim() ?? '')
  const [trigger, setTrigger] = useState('')
  const [error, setError] = useState('')
  const [existing, setExisting] = useState<ExperienceEntryRef>()
  const saving = useRef(false)
  const fact = knowledge === 'fact'
  const selectedName = projectName ?? projects?.find(project => project.id === projectId)?.name
  const scopeName = source
    ? iteration ? (iterationName ? tr('experiences.scopeIterationNamed', { name: iterationName }) : tr('experiences.iterationScopeLabel'))
      : (selectedName ? tr('experiences.scopeProjectNamed', { name: selectedName }) : tr('experiences.projectScopeLabel'))
    : (selectedName ? tr('experiences.scopeProjectNamed', { name: selectedName }) : '')
  const targetProjectId = source ? sourceProjectId : projectId
  const targetIterationId = source && iteration ? sourceIterationId : undefined
  function resultFor(entry: ExperienceEntryRef): RememberResult {
    return { status: entry.status, entry, ...(source && { source: { runId: source.runId, turnId: source.turnId, field: source.field,
      ...(source.field === 'supplement' && { supplement: source.supplement ?? 0 }) } }) }
  }
  async function findSaved(): Promise<RememberResult | undefined> {
    if (!targetProjectId) return
    const entries = await request<ProjectExperience[]>(`/project-experiences/${encodeURIComponent(targetProjectId)}`,
      'GET', undefined, undefined, rememberTimeout)
    const trimmed = text.trim()
    const expectedTrigger = fact ? undefined : trigger.trim() || undefined
    const matched = entries.find(item => item.projectId === targetProjectId && (item.iterationId ?? undefined) === targetIterationId
      && item.text === trimmed && (item.knowledge ?? 'practice') === knowledge && (item.trigger ?? undefined) === expectedTrigger
      && (source
        ? item.sources.some(entry => entry.runId === source.runId && entry.turnId === source.turnId && entry.field === source.field
          && (source.field !== 'supplement' || (entry.supplement ?? 0) === (source.supplement ?? 0)))
        : item.sources.length === 0))
    if (!matched) return
    return resultFor({ id: matched.id, projectId: matched.projectId, iterationId: matched.iterationId, revision: matched.revision,
      status: matched.status, scope: matched.iterationId ? 'iteration' : 'project' })
  }
  async function save() {
    if (saving.current) return
    saving.current = true
    setError('')
    setExisting(undefined)
    const origin = source ? { kind: 'message' as const, runId: source.runId, turnId: source.turnId, field: source.field,
      ...(source.field === 'supplement' && { supplement: source.supplement ?? 0 }), scope: iteration ? 'iteration' as const : 'project' as const }
      : { kind: 'project' as const, projectId }
    try {
      let result: RememberResult | undefined
      let unknown = false
      try {
        result = await request<RememberResult>('/experiences/remember', 'POST',
          { origin, text: text.trim(), knowledge, trigger: fact ? undefined : trigger.trim() || undefined }, undefined, rememberTimeout)
      } catch (failure) {
        if (failure instanceof RequestError) {
          if (failure.data.code === 'memory_duplicate') {
            const raw = failure.data.existing as ExperienceEntryRef | undefined
            const parsed = raw && typeof raw === 'object' ? existingEntry(failure.data, raw.projectId) : undefined
            if (parsed) setExisting(parsed)
            setError(message(failure))
          } else if (failure.status >= 500) unknown = true
          else setError(message(failure))
        } else unknown = true
      }
      if (unknown) {
        setError(tr('experiences.checkingSaveResult'))
        try { result = await findSaved() }
        catch { result = undefined }
        if (!result) setError(tr('experiences.saveResultUnknown'))
      }
      if (result) {
        setError('')
        saved(result)
      }
    } finally {
      saving.current = false
    }
  }
  return <Dialog title={source ? tr('experiences.rememberThis') : tr('experiences.addMemory')} onClose={close}>
    <EditForm onClose={close} onSubmit={save} submitLabel={fact ? tr('experiences.saveForReview') : tr('experiences.saveAndEnable')}
      submitDisabled={!text.trim() || text.length > experienceTextLimit || (!source && !projectId)}>
      {!source && <Field label={tr('experiences.project')}><Select value={projectId} onChange={event => setProjectId(event.target.value)}>
        <option value="">{tr('experiences.chooseProject')}</option>
        {projects?.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select></Field>}
      {source && <p className="caption memory-source-meta">{source.title
        ? source.attempt && source.turn ? tr('experiences.sourceTaskMeta', { title: source.title, attempt: source.attempt, turn: source.turn })
          : tr('experiences.sourceTaskMetaSimple', { title: source.title }) : ''}</p>}
      {source && <Field label={tr('experiences.originalMessage')}>
        <pre className="memory-original-text">{source.text}</pre>
      </Field>}
      <div className="form-columns">
        <Field label={tr('experiences.memoryType')}><Select value={knowledge} onChange={event => setKnowledge(event.target.value)}>
          {Object.entries(knowledgeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select></Field>
        {source && <Field label={tr('config.commandScope')}><Select value={iteration ? 'iteration' : 'project'} onChange={event => setIteration(event.target.value === 'iteration')}>
          <option value="project">{tr('experiences.sourceProject')}</option>
          {source.hasIteration && <option value="iteration">{tr('experiences.sourceIterationOnly')}</option>}
        </Select></Field>}
      </div>
      <Field label={source ? tr('experiences.confirmedExcerpt') : tr('experiences.memoryText')}
        detail={source ? tr('experiences.excerptHint') : text.length > experienceTextLimit ? tr('experiences.memoryLengthHint') : undefined}>
        <textarea rows={source ? 4 : 6} value={text} onChange={event => setText(event.target.value)}
          placeholder={knowledge === 'decision' ? tr('experiences.decisionPlaceholder') : tr('experiences.enterContextForFutureTasks')} />
      </Field>
      <p className="caption">{text.length} / {experienceTextLimit} · {scopeName}{scopeName ? ' · ' : ''}{fact ? tr('experiences.effectiveAfterReview') : tr('experiences.effectiveImmediately')}</p>
      {!fact && <Field label={tr('experiences.triggersOptional')} detail={tr('experiences.separateWithCommasLeaveBlankFor')}>
        <input maxLength={150} value={trigger} onChange={event => setTrigger(event.target.value)} />
      </Field>}
      <p className="caption">{fact ? tr('experiences.reviewBusinessFactsInMemoryAnd') : tr('experiences.memoryPrivacyHint')}</p>
      <ErrorLine text={error} />
      {existing && <p role="status" className="caption memory-duplicate">
        {tr('experiences.duplicateExisting')} <a href={memoryEntryHref(existing)}>{tr('experiences.viewExistingEntry')}</a>
      </p>}
    </EditForm>
  </Dialog>
}
