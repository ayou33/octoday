import { tr } from '../i18n/index.ts'
import { experienceStatusLabels } from '../i18n/labels.ts'
import { useEffect, useMemo, useState } from 'react'
import type { Catalog } from '../../shared/contracts.ts'
import type { ProjectExperience } from '../../shared/project-experiences.ts'
import { experienceTextLimit } from '../../shared/project-experiences.ts'
import type { Advice } from '../../shared/knowledge.ts'
import { materialAdvice, ruleRelation, ruleSignature, sameScope } from '../../shared/knowledge.ts'
import type { LearningReport, QualityReport } from '../../shared/task-quality.ts'
import { read, request, saveConfig } from '../api.ts'
import { ConfirmDialog, Dialog, DisclosureSummary, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'
import { pageHash } from '../routes.ts'

type Pair = { first: ProjectExperience; second: ProjectExperience; relation: 'similar' | 'conflict' }

function compare(items: ProjectExperience[]) {
  const pairs: Pair[] = []
  const candidates = items.filter(item => item.status === 'active' || item.status === 'pending')
    .map(item => ({ item, signature: ruleSignature(item.text) }))
  for (const [i, { item: first, signature }] of candidates.entries()) {
    for (let j = i + 1; j < candidates.length; j++) {
      const { item: second, signature: other } = candidates[j]
      if (first.projectId !== second.projectId || !sameScope(first, second)) continue
      const relation = ruleRelation(signature, other)
      if (!relation) continue
      pairs.push(first.status === 'pending' && second.status === 'active'
        ? { first: second, second: first, relation } : { first, second, relation })
    }
  }
  return pairs
}

export function KnowledgeReview({ catalog, items, scope, edit, reload }: {
  catalog: Catalog; items: ProjectExperience[]; scope: string; edit: (item: ProjectExperience) => void; reload: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [merge, setMerge] = useState<Pair>()
  const pairs = useMemo(() => open ? compare(items) : [], [items, open])
  const needsReview = items.filter(item => item.status === 'active' && item.feedback.inapplicable >= 2 &&
    item.feedback.inapplicable > item.feedback.helpful)
  const projectName = (item: ProjectExperience) => catalog.projects.find(p => p.id === item.projectId)?.name || tr('experiences.acrossProjects')
  return <details className="knowledge-review" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('experiences.knowledgeSuggestions')}</DisclosureSummary>
    {open && <div className="stack">
      <p className="caption">{tr('experiences.reviewSuggestionsHint')}</p>
      {pairs.map(pair => <div className="knowledge-item" key={pair.first.id + pair.second.id}>
        <strong>{pair.relation === 'conflict' ? tr('experiences.possibleConflict') : tr('experiences.similarContent')} · {projectName(pair.first)}</strong>
        {[pair.first, pair.second].map(item => <div className="knowledge-line" key={item.id}>
          <span>{item.text}</span><button className="button compact" onClick={() => edit(item)}>{tr('experiences.compare')}{experienceStatusLabels[item.status]}{tr('experiences.items')}</button>
        </div>)}
        {pair.relation === 'similar' && pair.first.knowledge !== 'fact' &&
          <button className="button compact" onClick={() => setMerge(pair)}>{tr('experiences.compareAndMerge')}</button>}
      </div>)}
      {needsReview.map(item => <div key={item.id} className="knowledge-item">
        <strong>{tr('experiences.narrowScopeSuggestion')} {projectName(item)}</strong>
        <div className="knowledge-line"><span>{item.feedback.inapplicable} {tr('experiences.rejectionCount')} {item.text}</span>
          <button className="button compact" onClick={() => edit(item)}>{tr('experiences.reviewMemory')}</button></div>
      </div>)}
      {!pairs.length && !needsReview.length && <p className="caption">{tr('experiences.noReviewSuggestions')}</p>}
      {scope && scope !== 'all' ? <MaterialAdvice key={scope} projectId={scope} catalog={catalog} reload={reload} />
        : <p className="caption">{tr('experiences.selectAProjectToCheckLinks')}</p>}
    </div>}
    {merge && <MergeDialog pair={merge} close={() => setMerge(undefined)} reload={reload} />}
  </details>
}

function MergeDialog({ pair: { first, second }, close, reload }: { pair: Pair; close: () => void; reload: () => Promise<void> }) {
  const [text, setText] = useState(first.text)
  return <Dialog title={tr('experiences.mergeMemories')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('experiences.confirmMerge')} onSubmit={async () => {
      await request('/experiences/' + first.id + '/merge', 'POST', { revision: first.revision, otherId: second.id, otherRevision: second.revision, text })
      await reload()
      close()
    }}>
      <p>{tr('experiences.keepTheFirstAs')}{experienceStatusLabels[first.status]}{tr('experiences.withANewVersionAndDisable')}</p>
      {[first, second].map(item => <div className="knowledge-item" key={item.id}>
        <strong>{experienceStatusLabels[item.status]} · {item.sources.length} {tr('experiences.sources')}</strong>
        <p>{item.text}</p>{item.guideNote && <p>{item.guideNote}</p>}
      </div>)}
      <Field label={tr('experiences.mergedText')} detail={tr('experiences.startsWithTheFirstEntryAdd')}>
        <textarea required rows={5} value={text} maxLength={experienceTextLimit} onChange={e => setText(e.target.value)} />
      </Field>
    </EditForm>
  </Dialog>
}

export function FactDialog({ item, close, reload }: { item: ProjectExperience; close: () => void; reload: () => Promise<void> }) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [text, setText] = useState(item.text)
  return <Dialog title={tr('experiences.convertToPendingResource')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('experiences.createPendingResource')} onSubmit={async () => {
      await request('/experiences/' + item.id + '/fact', 'POST', { revision: item.revision, name, factKey: key.trim() || undefined, text })
      await reload()
      close()
    }}>
      <p>{tr('experiences.createPendingHint', { scope: item.iterationId ? tr('projects.iteration') : tr('projects.project') })}</p>
      <Field label={tr('projects.resourceName')}><input required value={name} maxLength={150} onChange={e => setName(e.target.value)} /></Field>
      <Field label={tr('experiences.factIdOptional')} detail={tr('experiences.useTheSameIdForThe')}><input value={key} maxLength={150} onChange={e => setKey(e.target.value)} /></Field>
      <Field label={tr('labels.businessFacts')}><textarea required rows={5} value={text} maxLength={experienceTextLimit} onChange={e => setText(e.target.value)} /></Field>
    </EditForm>
  </Dialog>
}

function MaterialAdvice({ projectId, catalog, reload }: { projectId: string; catalog: Catalog; reload: () => Promise<void> }) {
  const [report, setReport] = useState<LearningReport>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingAdvice, setPendingAdvice] = useState<Advice>()
  useEffect(() => {
    const controller = new AbortController()
    read<QualityReport>('/task-quality?projectId=' + encodeURIComponent(projectId), controller.signal)
      .then(value => setReport(value.learning)).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [projectId])
  const resources = catalog.resources.filter(item => item.projectId === projectId &&
    (!item.iterationId || catalog.iterations.some(i => i.id === item.iterationId && !i.archivedAt)))
  const rows = report ? materialAdvice(resources, report) : []
  async function apply({ item, change }: Advice) {
    if (!change) return
    setPendingAdvice(undefined)
    setBusy(true)
    setError('')
    try {
      await saveConfig('resources', { ...item, ...change }, item)
      await reload()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <>
    <strong>{tr('experiences.recentResourceReview')}</strong>
    <ErrorLine text={error} />
    {!rows.length && !error && <p className="caption">{report ? tr('experiences.noResourceSuggestions') : tr('experiences.checkingResources')}</p>}
    {rows.map((row, index) => <div className="knowledge-item" key={index}>
      <strong>{row.item.name} · {row.title}</strong>
      <p className="caption">{row.detail}</p>
      <div className="action-row">
        <a href={pageHash('projects', projectId, row.item.iterationId) + '?section=elements'}>{tr('experiences.viewResource')}</a>
        {row.change && <button className="button compact" disabled={busy} onClick={() => setPendingAdvice(row)}>{tr('experiences.applySuggestion')}</button>}
      </div>
    </div>)}
    {pendingAdvice && <ConfirmDialog title={tr('experiences.applySuggestion')}
      description={tr('experiences.confirmUpdate', { name: pendingAdvice.item.name, title: pendingAdvice.title })}
      confirmLabel={tr('common.confirmAction')} danger={false} busy={busy}
      onClose={() => { if (!busy) setPendingAdvice(undefined) }} onConfirm={() => void apply(pendingAdvice)} />}
  </>
}
