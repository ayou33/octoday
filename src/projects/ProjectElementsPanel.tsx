import type { RefObject } from 'react'
import { BookOpen, ChevronDown, ChevronUp, FolderOpen, Link2, Plus } from 'lucide-react'
import type { Iteration, Project, Resource } from '../../shared/contracts.ts'
import { factNote, retired } from '../../shared/facts.ts'
import { ExternalLink } from '../components/ui.tsx'
import { ItemActions, remove } from '../components/config.tsx'
import { ResourceHealth } from './ResourceOrganization.tsx'

const resourceKinds = { url: 'URL', file: '本地路径', text: '文本' }

export function ProjectElementsPanel({
  project, iteration, resources, scoped, factItems, factWarnings, frozen, elementsPanel, elementsTitle, elementsScope,
  elementsExpanded, elementsContentId, onAddElement, onToggleElements, openElement, refresh,
}: {
  project: Project; iteration?: Iteration; resources: Resource[]; scoped: Resource[]; factItems: Map<string, Resource>
  factWarnings: Set<string>; frozen: boolean; elementsPanel: RefObject<HTMLElement | null>; elementsTitle: string
  elementsScope: string; elementsExpanded: boolean; elementsContentId: string; onAddElement: () => void
  onToggleElements: () => void; openElement: (element: Resource) => void; refresh: () => Promise<void>
}) {
  return <section ref={elementsPanel} className="panel elements-panel"><div className="panel-header"><div>
    <h2 className="elements-heading"><span>{elementsTitle}</span><span className="chip">{resources.length}</span></h2>
    <p>{iteration ? '补充本次迭代特有的需求、设计和其他信息。' : '集中管理活动或项目的需求、设计、接口和交付信息。'}</p></div>
    <div className="action-row">
      {!frozen && <button className="button" onClick={onAddElement}><Plus size={16} />添加要素</button>}
      <button className="button" type="button" aria-expanded={elementsExpanded} aria-controls={elementsContentId}
        aria-label={`${elementsExpanded ? '收起' : '展开'}${elementsTitle}`} onClick={onToggleElements}>
        {elementsExpanded ? <><ChevronUp size={16} />收起</> : <><ChevronDown size={16} />展开</>}
      </button>
    </div>
  </div>
    {!!scoped.length && <ResourceHealth iterationId={iteration?.id} key={elementsScope} resources={scoped} frozen={frozen} />}
    <div id={elementsContentId} hidden={!elementsExpanded}>
      {resources.length ? <ul className="elements-grid">{resources.map(item => <li className="element-card" key={item.id}>
        <div className="element-card-heading">
          <div className="list-icon" aria-hidden="true">{item.kind === 'url' ? <Link2 size={18} /> : <FolderOpen size={18} />}</div>
          <strong className="element-card-name"><button type="button" className="element-card-edit" onClick={() => openElement(item)}
            aria-label={`${frozen ? '查看' : '编辑'}${item.name}`}>{item.name}</button></strong>
          {item.prompt && <div className="element-card-note">
            <button type="button" className="icon-button" aria-label="查看说明" aria-describedby={`${elementsContentId}-note-${item.id}`}><BookOpen size={16} /></button>
            <div className="element-card-tooltip" role="tooltip" id={`${elementsContentId}-note-${item.id}`} tabIndex={0}>{item.prompt}</div>
          </div>}
        </div>
        {(item.module || item.tags?.length || item.relatedIds?.length || item.factKey) ? <small className="caption">
          {[item.module, item.tags?.join('、'), item.relatedIds?.length ? item.relatedIds.length + ' 项关联' : '', item.factKey].filter(Boolean).join(' · ')}
        </small> : null}
        {(item.factStatus || item.critical) && <small className={factWarnings.has(item.id) ? 'scope-conflict' : 'caption'}>
          {[item.critical && !retired(factItems.get(item.id) ?? item) && '关键资料', factNote(factItems.get(item.id) ?? item, factWarnings)].filter(Boolean).join(' · ')}
        </small>}
        <div className="element-card-value muted">{item.kind === 'url' ? <ExternalLink href={item.value}>{item.value}</ExternalLink> : item.value}</div>
        <div className="element-card-footer">
          <span className="caption">{item.category} · {resourceKinds[item.kind]}{item.fetch && item.kind === 'url' ? ' · 读取内容' : ''}</span>
          {!frozen && <ItemActions name={item.name} onDelete={() => remove('resources', item.id, refresh)} />}
        </div>
      </li>)}</ul> : <div className="panel-note">支持文本、链接或项目内文件。</div>}
    </div>
  </section>
}
