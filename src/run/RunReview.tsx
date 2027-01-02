import { Select } from '../components/Select.tsx'
import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { causeLabels, experienceStatusLabels, reviewLabels } from '../i18n/labels.ts'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ClipboardCheck, Pencil } from 'lucide-react'
import type { Catalog, Run } from '../../shared/contracts.ts'
import { goalImageTypes, goalImageUrl, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { parallelFileWarning, reviewCauses, deliveryLabel, deliveryPath, maxReviewNote, reviewImageId, reviewStatuses } from '../../shared/task-review.ts'
import type { ReviewCause, ReviewEvidence, ReviewItem, ReviewStatus, TaskDelivery } from '../../shared/task-review.ts'
import { read, request } from '../api.ts'
import type { ReviewCorrectionReceipt, ReviewExperienceLink } from '../../shared/project-experiences.ts'
import { pageHash } from '../routes.ts'
import { ReviewBasis } from './ReviewBasis.tsx'
import { Dialog, EditForm, ExternalLink, Field } from '../components/ui.tsx'
import { readImageContent } from '../tasks/task-goal.ts'

const correctionHints: Partial<Record<ReviewCause, string>> = {
  missing: '实施前逐项核对需求和验收清单，交付时列出未覆盖项。',
  intent: '开始前确认目标和本轮边界，对不明确的要求先提问。',
  outdated: '核对依据的版本和替代关系，遇到冲突先确认当前适用的要求。',
  unread: '先查阅关联的关键资料原文，无法读取时明确说明缺口。',
  scope: '只修改本轮确认的范围，保留无关行为和已有改动。',
  verification: '交付前按验收条件逐项验证，记录证据和未验证的原因。',
}

function screenshotUrl(run: Run, item: ReviewItem) {
  return `${goalImageUrl(run.id, reviewImageId(item.id))}?revision=${run.revision ?? 0}`
}

function ReviewEditor({ run, item, close, onSaved }: { run: Run; item: ReviewItem; close: () => void; onSaved: (run: Run, correction?: ReviewCorrectionReceipt) => void }) {
  const [revision] = useState(run.revision ?? 0)
  const [status, setStatus] = useState<ReviewStatus>(item.review?.status ?? 'pending')
  const [cause, setCause] = useState(item.review?.cause)
  const [correction, setCorrection] = useState('')
  const canLearn = status === 'failed' && cause && cause !== 'addition'
  const [note, setNote] = useState(item.review?.note ?? '')
  const [screenshot, setScreenshot] = useState<File | null>()
  const [position, setPosition] = useState(item.review?.evidence ? `${item.review.evidence.stage}:${item.review.evidence.attempt}` : '')
  const [choice, setChoice] = useState(item.review?.evidence?.kind === 'files' ? `file:${item.review.evidence.path}` : item.review?.evidence?.kind ?? '')
  const attempts = run.stages.flatMap((stage, index) => run.attempts[index]?.flatMap(attempt => {
    const paths = attempt.fileChanges?.files.map(file => file.path) ?? attempt.acceptance?.files ?? []
    return attempt.test || paths.length ? [{ key: `${index}:${attempt.number}`, stage: index, name: stage.name, attempt, paths }] : []
  }) ?? [])
  const selected = attempts.find(attempt => attempt.key === position)
  const fileInput = useRef<HTMLInputElement>(null)

  async function save() {
    if (screenshot && (!goalImageTypes.some(type => type === screenshot.type) || screenshot.size > maxGoalImageBytes)) {
      throw new Error(tr('run.chooseAPngJpegOrWebp'))
    }
    if (selected && !choice) throw new Error(tr('run.chooseFilesOrTestsFromThis'))
    const evidence: ReviewEvidence | undefined = selected && choice
      ? { stage: selected.stage, attempt: selected.attempt.number, ...(choice === 'test' ? { kind: 'test' } : { kind: 'files', path: choice.slice(5) }) }
      : undefined
    const next = await request<Run & { reviewCorrection?: ReviewCorrectionReceipt }>(`/runs/${encodeURIComponent(run.id)}/review/${encodeURIComponent(item.id)}`, 'POST', {
      revision, status, cause: status === 'failed' ? cause : undefined,
      correction: canLearn && correction.trim() ? correction.trim() : undefined, note, evidence, screenshot: screenshot ? await readImageContent(screenshot) : screenshot,
    })
    onSaved(next, next.reviewCorrection)
    close()
  }

  return <Dialog title={tr('run.recordReview')} note={item.text} onClose={close}>
    <EditForm onClose={close} onSubmit={save} submitLabel={tr('run.saveReview')}>
      <Field label={tr('run.outcome')}><Select autoFocus value={status} onChange={event => setStatus(event.target.value as ReviewStatus)}>
        {reviewStatuses.map(status => <option key={status} value={status}>{reviewLabels[status]}</option>)}
      </Select></Field>
      {status === 'failed' && <Field label={tr('run.reasonForFailureOptional')}>
        <Select value={cause ?? ''} onChange={event => setCause(reviewCauses.find(key => key === event.target.value))}>
          <option value="">{tr('run.undecided')}</option>
          {reviewCauses.map(key => <option key={key} value={key}>{causeLabels[key]}</option>)}
        </Select>
      </Field>}
      {canLearn && !correction && cause && correctionHints[cause] && <button className="button compact" type="button"
        onClick={() => setCorrection(correctionHints[cause] ?? '')}>{tr('run.draftLessonFromReason')}</button>}
      {canLearn && <Field label={tr('run.correctiveLessonOptional')} detail={tr('run.savedToMemoryForReviewIdentical')}>
        <textarea rows={2} maxLength={600} value={correction} onChange={event => setCorrection(event.target.value)}
          placeholder={tr('run.forExampleVerifyTheRewardWas')}/>
      </Field>}
      <Field label={tr('run.notesOptional')}><textarea rows={3} maxLength={maxReviewNote} value={note} onChange={event => setNote(event.target.value)} /></Field>
      {attempts.length > 0 && <Field label={tr('run.evidenceOptional')}><Select value={position} onChange={event => { setPosition(event.target.value); setChoice('') }}>
        <option value="">{tr('run.chooseStageAndAttempt')}</option>
        {attempts.map(item => <option key={item.key} value={item.key}>{item.name} {tr('run.turn')} {item.attempt.number} {tr('experiences.times')}</option>)}
      </Select></Field>}
      {selected && <Field label={tr('run.filesOrTests')} detail={parallelFileWarning(selected.attempt)}><Select value={choice} onChange={event => setChoice(event.target.value)}>
        <option value="">{tr('run.chooseEvidence')}</option>
        {selected.attempt.test && <option value="test">{tr('run.testResultExitCode')} {selected.attempt.test.code ?? tr('run.unknown')}</option>}
        {selected.paths.map(path => <option key={path} value={`file:${path}`}>{path}</option>)}
      </Select></Field>}
      <div className="action-row">
        <input ref={fileInput} type="file" accept={goalImageTypes.join(',')} hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (file) setScreenshot(file)
          event.currentTarget.value = ''
        }} />
        <button type="button" className="button compact" data-file-picker onClick={() => fileInput.current?.click()}>{tr('run.chooseScreenshot')}</button>
        {screenshot && <span className="caption path">{screenshot.name}</span>}
        {screenshot === undefined && item.review?.screenshot && <ExternalLink href={screenshotUrl(run, item)}>{tr('run.viewSavedScreenshot')}</ExternalLink>}
        {(screenshot || screenshot === undefined && item.review?.screenshot) && <button type="button" className="button compact"
          onClick={() => setScreenshot(null)}>{tr('run.removeScreenshot')}</button>}
      </div>
    </EditForm>
  </Dialog>
}

export function ChainDeliverySummary({ delivery, runId }: { delivery: TaskDelivery; runId: string }) {
  return <section className="run-evidence-card task-review" aria-label={tr('run.taskChainDelivery')}>
    <header><h4><ClipboardCheck size={15} />{tr('run.taskChainDelivery')}</h4><span className="status run-evidence-value">{deliveryLabel(delivery)}</span></header>
    {!!delivery.items.length && <ul className="run-evidence-list delivery-acceptance-list">
      {delivery.items.map(item => {
        const status = item.review?.status ?? 'pending'
        const label = item.runStatus === 'failed' ? tr('run.followUpFailed') : item.runStatus === 'interrupted' ? tr('run.followUpInterrupted')
          : item.runStatus !== 'succeeded' && item.runId !== delivery.rootId ? tr('run.waitingForFollowUp') : reviewLabels[status]
        return <li key={item.id}>
          <div className="delivery-acceptance-heading">
            <strong>{item.text}</strong><span className={`review-status review-status--${status}`}>{label}</span>
          </div>
          <div className="action-row">
            {item.runId !== runId && <a className="run-evidence-action" href={deliveryPath(item.runId, item.id)}>{tr('run.viewRetestTurn')}<ArrowRight size={14} /></a>}
            {item.review?.evidence && <a className="run-evidence-action" href={deliveryPath(item.runId, item.id, item.review.evidence)}>
              {item.review.evidence.kind === 'test' ? tr('run.viewLinkedTests') : item.review.evidence.path}<ArrowRight size={14} />
            </a>}
            {item.review?.screenshot && <ExternalLink className="run-evidence-action" href={goalImageUrl(item.runId, reviewImageId(item.id))}>
              {tr('run.viewReviewScreenshot')}</ExternalLink>}
          </div>
        </li>
      })}
    </ul>}
    {!!delivery.blockers.length && <ul className="run-evidence-list delivery-acceptance-list">
      {delivery.blockers.map(blocker => <li key={`${blocker.runId}:${blocker.stage}`}>
        <strong>{blocker.name} {tr('run.checkStageVerification')}</strong>
        <p className="run-evidence-detail">{serverMessage(blocker.message)}</p>
        <a className="run-evidence-action" href={deliveryPath(blocker.runId, undefined, blocker)}>{tr('run.viewStage')}<ArrowRight size={14} /></a>
      </li>)}
    </ul>}
  </section>
}

export function RunReview({ run, catalog, focus, target, reviewItemId, editable, followups, onSaved, onInspect, onContinue, connected }: {
  run: Run; catalog: Catalog; focus?: boolean; target?: { id: string }; reviewItemId?: string; editable: boolean; followups?: Record<string, string>; onSaved: (run: Run) => void; connected?: boolean
  onInspect: (evidence: ReviewEvidence) => void; onContinue?: (item: ReviewItem) => void
}) {
  const [editing, setEditing] = useState<string>()
  const region = useRef<HTMLElement>(null)
  const items = run.reviewItems ?? []
  const item = items.find(item => item.id === editing)
  const [linkState, setLinkState] = useState<{ runId: string; entries: Record<string, { link: ReviewExperienceLink; local: number; query: number }> }>(() => ({ runId: run.id, entries: {} }))
  const localVersion = useRef(0)
  const queryVersion = useRef(0)
  const links = linkState.runId === run.id ? Object.values(linkState.entries).map(entry => entry.link) : []
  const reviewed = run.reviewItems?.some(item => item.review) ?? false
  useEffect(() => {
    localVersion.current = 0
    queryVersion.current = 0
    setLinkState({ runId: run.id, entries: {} })
  }, [run.id])
  useEffect(() => {
    if (!reviewed || linkState.runId !== run.id) return
    let disposed = false
    let retry: number | undefined
    let controller: AbortController | undefined
    const load = () => {
      controller = new AbortController()
      const current = ++queryVersion.current
      const localAtStart = localVersion.current
      read<ReviewExperienceLink[]>(`/runs/${encodeURIComponent(run.id)}/review-experiences`, controller.signal)
        .then(value => {
          if (disposed || controller?.signal.aborted || current !== queryVersion.current) return
          setLinkState(state => {
            if (state.runId !== run.id) return state
            const entries = { ...state.entries }
            for (const link of value) {
              const key = link.reviewItemId + ':' + link.id
              const existing = entries[key]
              if (existing && existing.local > localAtStart) continue
              entries[key] = { link, local: existing?.local ?? 0, query: current }
            }
            return { runId: run.id, entries }
          })
        })
        .catch(() => {
          if (disposed || controller?.signal.aborted) return
          retry = window.setTimeout(load, 5000)
        })
    }
    void load()
    return () => {
      disposed = true
      queryVersion.current++
      window.clearTimeout(retry)
      controller?.abort()
    }
  }, [run.id, reviewed, linkState.runId, connected])
  function mergeCorrection(next: Run, correction?: ReviewCorrectionReceipt) {
    onSaved(next)
    if (!correction?.entry || !correction.reviewItemId) return
    const link: ReviewExperienceLink = { id: correction.entry.id, status: correction.entry.status, revision: correction.entry.revision,
      text: '', projectId: correction.entry.projectId, iterationId: correction.entry.iterationId, reviewItemId: correction.reviewItemId }
    const local = ++localVersion.current
    setLinkState(state => {
      const base = state.runId === run.id ? state.entries : {}
      const key = link.reviewItemId + ':' + link.id
      return { runId: run.id, entries: { ...base, [key]: { link, local, query: 0 } } }
    })
  }
  useEffect(() => {
    if ((!focus && !target) || !region.current) return
    const card = Array.from(region.current.querySelectorAll<HTMLElement>('[data-review-item]'))
      .find(element => element.dataset.reviewItem === (target?.id ?? reviewItemId)) ?? region.current
    card.scrollIntoView({ block: 'nearest' })
    card.focus({ preventScroll: true })
  }, [focus, target, reviewItemId])
  if (!items.length) return null
  const passed = items.filter(item => item.review?.status === 'passed').length
  return <section ref={region} tabIndex={-1} className="run-evidence-card task-review" aria-label={tr('run.reviewItems')}>
    <header><h4><ClipboardCheck size={15} />{tr('run.reviewThisTurn')}</h4><span className="status run-evidence-value">{passed} / {items.length} {tr('experiences.passed')}</span></header>
    <ul className="run-evidence-list delivery-acceptance-list">
      {items.map(item => {
        const status = item.review?.status ?? 'pending'
        const evidence = item.review?.evidence
        return <li key={item.id} tabIndex={-1} data-review-item={item.id}>
          <div className="delivery-acceptance-heading">
            <strong>{item.text}</strong><span className={`review-status review-status--${status}`}>{reviewLabels[status]}</span>
          </div>
          {item.resourceId && <ReviewBasis run={run} item={item} catalog={catalog} />}
          {item.review?.cause && <p className="caption">{tr('run.failureReason')} {causeLabels[item.review.cause]}</p>}
          {item.review?.note && <p className="run-evidence-detail delivery-summary-output">{item.review.note}</p>}
          {links.filter(link => link.reviewItemId === item.id).map(link => <p className="caption review-correction-link" key={link.id}>
            {tr('run.reviewCorrection')} · {experienceStatusLabels[link.status]} · <a href={`${pageHash('experiences', link.projectId)}?status=${link.status}&item=${encodeURIComponent(link.id)}`}>{tr('experiences.viewSavedEntry')}</a>
          </p>)}
          <div className="action-row">
            {evidence && <button type="button" className="run-evidence-action" onClick={() => onInspect(evidence)}>
              {evidence.kind === 'files' ? evidence.path : tr('run.viewLinkedTests')}<ArrowRight size={14} />
            </button>}
            {item.review?.screenshot && <ExternalLink className="run-evidence-action" href={screenshotUrl(run, item)}>{tr('run.viewScreenshot')}</ExternalLink>}
            {editable && !followups?.[item.id] && <button type="button" className="run-evidence-action" onClick={() => setEditing(item.id)}><Pencil size={14} />{tr('run.recordDecision')}</button>}
            {followups?.[item.id]
              ? <a className="run-evidence-action" href={`#/runs/${encodeURIComponent(followups[item.id])}`}>{tr('run.viewFollowUp')}<ArrowRight size={14} /></a>
              : status === 'failed' && onContinue && <button type="button" className="button compact" onClick={() => onContinue(item)}>{tr('run.followUpItem')}</button>}
          </div>
        </li>
      })}
    </ul>
    {editable && item && <ReviewEditor key={item.id} run={run} item={item} onSaved={mergeCorrection} close={() => setEditing(undefined)} />}
  </section>
}
