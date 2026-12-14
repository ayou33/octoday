import { useEffect, useMemo, useState } from 'react'
import type { Catalog } from '../../shared/contracts.ts'
import type { ProjectExperience } from '../../shared/project-experiences.ts'
import { experienceStatusLabels, experienceTextLimit } from '../../shared/project-experiences.ts'
import type { Advice } from '../../shared/knowledge.ts'
import { materialAdvice, ruleRelation, ruleSignature, sameScope } from '../../shared/knowledge.ts'
import type { LearningReport, QualityReport } from '../../shared/task-quality.ts'
import { read, request, saveConfig } from '../api.ts'
import { Dialog, DisclosureSummary, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'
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
  const projectName = (item: ProjectExperience) => catalog.projects.find(p => p.id === item.projectId)?.name || '跨项目'
  return <details className="knowledge-review" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>知识更新建议</DisclosureSummary>
    {open && <div className="stack">
      <p className="caption">按当前范围检查待确认和已启用的内容。文字相近、数字或否定词不同只作提示，处理前请核对来源。</p>
      {pairs.map(pair => <div className="knowledge-item" key={pair.first.id + pair.second.id}>
        <strong>{pair.relation === 'conflict' ? '可能冲突' : '内容相似'} · {projectName(pair.first)}</strong>
        {[pair.first, pair.second].map(item => <div className="knowledge-line" key={item.id}>
          <span>{item.text}</span><button className="button compact" onClick={() => edit(item)}>核对{experienceStatusLabels[item.status]}项</button>
        </div>)}
        {pair.relation === 'similar' && pair.first.knowledge !== 'fact' &&
          <button className="button compact" onClick={() => setMerge(pair)}>对比并合并</button>}
      </div>)}
      {needsReview.map(item => <div key={item.id} className="knowledge-item">
        <strong>建议缩小适用范围或停用 · {projectName(item)}</strong>
        <div className="knowledge-line"><span>{item.feedback.inapplicable} 次不适用 · {item.text}</span>
          <button className="button compact" onClick={() => edit(item)}>复核经验</button></div>
      </div>)}
      {!pairs.length && !needsReview.length && <p className="caption">暂无相似、冲突或负反馈较多的经验。</p>}
      {scope && scope !== 'all' ? <MaterialAdvice key={scope} projectId={scope} catalog={catalog} reload={reload} />
        : <p className="caption">在上方选择具体项目，可检查要素关联、关键资料与过期风险。</p>}
    </div>}
    {merge && <MergeDialog pair={merge} close={() => setMerge(undefined)} reload={reload} />}
  </details>
}

function MergeDialog({ pair: { first, second }, close, reload }: { pair: Pair; close: () => void; reload: () => Promise<void> }) {
  const [text, setText] = useState(first.text)
  return <Dialog title="合并经验" onClose={close}>
    <EditForm onClose={close} submitLabel="确认合并" onSubmit={async () => {
      await request('/experiences/' + first.id + '/merge', 'POST', { revision: first.revision, otherId: second.id, otherRevision: second.revision, text })
      await reload()
      close()
    }}>
      <p>第一条保留为「{experienceStatusLabels[first.status]}」并生成新版本，第二条停用。合并保留双方来源，旧反馈不计入新版本。</p>
      {[first, second].map(item => <div className="knowledge-item" key={item.id}>
        <strong>{experienceStatusLabels[item.status]} · {item.sources.length} 条来源</strong>
        <p>{item.text}</p>{item.guideNote && <p>{item.guideNote}</p>}
      </div>)}
      <Field label="合并后正文" detail="默认保留第一条，请补充第二条中的有效信息。">
        <textarea required rows={5} value={text} maxLength={experienceTextLimit} onChange={e => setText(e.target.value)} />
      </Field>
    </EditForm>
  </Dialog>
}

export function FactDialog({ item, close, reload }: { item: ProjectExperience; close: () => void; reload: () => Promise<void> }) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [text, setText] = useState(item.text)
  return <Dialog title="转为待确认要素" onClose={close}>
    <EditForm onClose={close} submitLabel="创建待确认要素" onSubmit={async () => {
      await request('/experiences/' + item.id + '/fact', 'POST', { revision: item.revision, name, factKey: key.trim() || undefined, text })
      await reload()
      close()
    }}>
      <p>在原{item.iterationId ? '迭代' : '项目'}新增「需求」文本要素，不替换已有要求。默认排除厂商 API 发送。原建议移入「已忽略」保留来源。</p>
      <Field label="要素名称"><input required value={name} maxLength={150} onChange={e => setName(e.target.value)} /></Field>
      <Field label="事实标识（可选）" detail="同一事项使用相同标识，便于后续核对冲突。"><input value={key} maxLength={150} onChange={e => setKey(e.target.value)} /></Field>
      <Field label="业务事实"><textarea required rows={5} value={text} maxLength={experienceTextLimit} onChange={e => setText(e.target.value)} /></Field>
    </EditForm>
  </Dialog>
}

function MaterialAdvice({ projectId, catalog, reload }: { projectId: string; catalog: Catalog; reload: () => Promise<void> }) {
  const [report, setReport] = useState<LearningReport>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    read<QualityReport>('/task-quality?projectId=' + encodeURIComponent(projectId), controller.signal)
      .then(value => setReport(value.learning)).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [projectId])
  const resources = catalog.resources.filter(item => item.projectId === projectId &&
    (!item.iterationId || catalog.iterations.some(i => i.id === item.iterationId && !i.archivedAt)))
  const rows = report ? materialAdvice(resources, report) : []
  async function apply({ item, change, title }: Advice) {
    if (!change || !window.confirm('将修改「' + item.name + '」。' + title + '，确认应用？')) return
    setBusy(true)
    setError('')
    try {
      await saveConfig('resources', { ...item, ...change }, item)
      await reload()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <>
    <strong>要素整理 · 最近 100 条已结束记录</strong>
    <ErrorLine text={error} />
    {!rows.length && !error && <p className="caption">{report ? '暂无要素更新建议。' : '正在检查要素…'}</p>}
    {rows.map((row, index) => <div className="knowledge-item" key={index}>
      <strong>{row.item.name} · {row.title}</strong>
      <p className="caption">{row.detail}</p>
      <div className="action-row">
        <a href={pageHash('projects', projectId, row.item.iterationId) + '?section=elements'}>查看要素</a>
        {row.change && <button className="button compact" disabled={busy} onClick={() => void apply(row)}>应用建议</button>}
      </div>
    </div>)}
  </>
}
