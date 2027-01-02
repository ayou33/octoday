import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { BookmarkPlus } from 'lucide-react'
import type { Catalog, Run } from '../../shared/contracts.ts'
import { usesCloudInference } from '../../shared/contracts.ts'
import { experienceTextLimit, recordedTaskType } from '../../shared/project-experiences.ts'
import type { AppliedExperience, ExperienceFeedback, ExperienceOrigin } from '../../shared/project-experiences.ts'
import { read, request } from '../api.ts'
import { Check, Dialog, EditForm, ErrorLine, Field, FoldChevron, executorSelectOptions, hasExecutor, message } from '../components/ui.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'
import { ExperienceTaskType } from '../components/ExperienceTaskType.tsx'
import { pageHash } from '../routes.ts'

export function ExtractExperience({ run, catalog, focusTurn }: { run: Run; catalog: Catalog; focusTurn?: string }) {
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')
  return <div className="action-row">
    <button className="button compact" type="button" onClick={() => setOpen(true)}><BookmarkPlus size={15} />{tr('run.extractLessons')}</button>
    {notice && <span className="caption" role="status">{notice} <a href={pageHash('experiences')}>{tr('run.viewLessons')}</a></span>}
    {open && <ExperienceSourceDialog run={run} catalog={catalog} focusTurn={focusTurn} close={() => setOpen(false)} done={created => {
      setNotice(created ? tr('run.lessonsEnabled', { count: created }) : tr('run.anIdenticalLessonExistsInThis'))
      setOpen(false)
    }} />}
  </div>
}

function ExperienceSourceDialog({ run, catalog, focusTurn, close, done }: {
  run: Run; catalog: Catalog; focusTurn?: string; close: () => void; done: (created: number) => void
}) {
  const path = `/runs/${encodeURIComponent(run.id)}/experience-extraction`
  const [turns, setTurns] = useState<{ id: string; label: string }[]>()
  const [turn, setTurn] = useState(focusTurn ?? '')
  const [scope, setScope] = useState<ExperienceOrigin['scope']>(run.iteration ? 'iteration' : 'project')
  const [taskType, setTaskType] = useState(recordedTaskType(run))
  const [texts, setTexts] = useState([''])
  const [executorId, setExecutorId] = useState('')
  const [mode, setMode] = useState<'manual' | 'executor'>('manual')
  const [allowExternal, setAllowExternal] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [generatedFrom, setGeneratedFrom] = useState<string>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void read<{ turns: NonNullable<typeof turns>; executorId: string }>(path, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setTurns(result.turns)
      setTurn(current => result.turns.some(item => item.id === current) ? current : '')
      setExecutorId(result.executorId)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [path])
  const external = !!executorId && usesCloudInference(catalog.engines.find(engine => engine.id === executorId))
  async function generate() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      const result = await request<string[]>(path, 'POST', { executorId, turn: turn || undefined, allowExternal })
      if (result.length) { setTexts(result); setGeneratedFrom(turn); setNotice(tr('run.lessonReviewHint')) }
      else setNotice(tr('run.noReusableLessonsFoundEnterOne'))
    } catch (error) { setError(message(error)) }
    finally { setGenerating(false) }
  }
  const sourceChanged = mode === 'executor' && generatedFrom !== undefined && generatedFrom !== turn
  return <Dialog wide title={tr('run.extractLessons')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('run.submitAndEnable')} submitDisabled={generating || sourceChanged || !texts.some(text => text.trim())
      || taskType?.trim() === '' || (!!turn && !turns)} onSubmit={async () => {
      const { created } = await request<{ created: number }>(path, 'PUT', {
        turn: turn || undefined, scope, taskType: taskType?.trim() || undefined, texts: texts.filter(text => text.trim()),
      })
      done(created)
    }}>
      <ErrorLine text={error} />
      <div className="form-columns">
        <Field label={tr('run.sourceRange')} detail={tr('run.chooseACompletedTurnEntireTask')}><Select disabled={generating} value={turn} onChange={event => setTurn(event.target.value)}>
          <option value="">{tr('run.entireTask')}</option>{turns?.map((item, index) => <option key={item.id} value={item.id}>{tr('run.turnPrefix')} {index + 1} {tr('run.turnSeparator')} {item.label}</option>)}
        </Select></Field>
        <Field label={tr('run.inputMethod')}><Select disabled={generating} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="manual">{tr('run.enterManually')}</option><option value="executor">{tr('run.extractWithExecutor')}</option>
        </Select></Field>
      </div>
      {mode === 'executor' && <>
        <Field label={tr('run.executor')}><Select disabled={generating} value={executorId} onValueChange={value => { setExecutorId(value); setAllowExternal(false) }}
          options={[{ value: '', label: tr('experiences.chooseAgentOrApi') }, ...executorSelectOptions(catalog, 'optimization')] as SelectItem[]} /></Field>
        {external && <Check checked={allowExternal} onChange={setAllowExternal} detail={tr('run.lessonPrivacyHint')}>
          {tr('run.cloudConsent')} </Check>}
        <div className="action-row"><button className="button" type="button" disabled={generating || (!!turn && !turns)
          || !hasExecutor(catalog, executorId, 'optimization') || !!(external && !allowExternal)} onClick={() => void generate()}>
          {generating ? tr('run.extracting') : tr('run.suggestLessons')}</button></div>
        {(notice || sourceChanged) && <p className="caption" role="status">{sourceChanged ? tr('run.lessonScopeChanged') : notice}</p>}
      </>}
      {texts.map((text, index) => <Field key={index} label={texts.length > 1 ? tr('run.lessonNumber', { number: index + 1 }) : tr('run.lesson')}
        detail={texts.length > 1 ? tr('run.clearThisEntryToExcludeIt') : undefined}>
        <textarea rows={4} disabled={generating} maxLength={experienceTextLimit} value={text}
          onChange={event => setTexts(current => current.map((item, i) => index === i ? event.target.value : item))} />
      </Field>)}
      <Field label={tr('config.commandScope')} detail={scope === 'global' ? tr('run.crossProjectWarning') : undefined}>
        <Select value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
          {run.iteration && <option value="iteration">{tr('projects.currentIteration')}</option>}
          <option value="project">{tr('preferences.currentProject')}</option><option value="global">{tr('experiences.acrossProjects')}</option>
        </Select>
      </Field>
      <ExperienceTaskType value={taskType} change={setTaskType} />
    </EditForm>
  </Dialog>
}

export function AppliedExperiences({ runId, entries, allowFeedback }: { runId: string; entries: AppliedExperience[]; allowFeedback: boolean }) {
  const path = `/runs/${encodeURIComponent(runId)}/experience-feedback`
  const [values, setValues] = useState<Record<string, ExperienceFeedback>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!allowFeedback) return
    const controller = new AbortController()
    void read<Record<string, ExperienceFeedback>>(path, controller.signal).then(setValues).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [path, allowFeedback])

  async function send(item: AppliedExperience, value: ExperienceFeedback) {
    setBusy(true)
    setError('')
    try {
      await request(path, 'PUT', { experienceId: item.id, revision: item.revision, value })
      setValues(current => ({ ...current, [`${item.id}:${item.revision}`]: value }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <details className="event-item" open><summary>{tr('run.projectMemoriesUsed')} {entries.length} {tr('experiences.entries')}<FoldChevron /></summary>
    <div className="scope-body">
      {entries.map(item => <div key={item.id} className="stack">
        <div className="experience-text">{item.text}</div>
        <small className="caption">{tr('about.version')} {item.revision}{item.reason && ' · ' + item.reason} · {' '}
          <a href={pageHash('experiences') + '?item=' + encodeURIComponent(item.id)}>{tr('experiences.maintenanceViewMemory')}</a>
        </small>
        {allowFeedback && <div className="action-row" role="group" aria-label={tr('run.memoryFeedback')}>
          {(['helpful', 'inapplicable'] as const).map(value => {
            const selected = values?.[`${item.id}:${item.revision}`] === value
            return <button key={value} type="button" className={`button compact${selected ? ' primary' : ''}`} disabled={busy || !values}
              aria-pressed={selected} onClick={() => void send(item, value)}>{value === 'helpful' ? tr('run.helpful') : tr('run.notApplicable')}</button>
          })}
        </div>}
      </div>)}
      {allowFeedback &&
        <p className="caption">{tr('experiences.usageFeedbackHint')}</p>}
      <ErrorLine text={error} />
    </div>
  </details>
}
