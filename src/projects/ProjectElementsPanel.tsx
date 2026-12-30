import { categoryLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import type { RefObject } from 'react'
import { BookOpen, ChevronDown, ChevronUp, FolderOpen, Link2, Plus } from 'lucide-react'
import type { Iteration, Project, Resource } from '../../shared/contracts.ts'
import { retired } from '../../shared/facts.ts'
import { factNoteText } from '../i18n/labels.ts'
import { ExternalLink } from '../components/ui.tsx'
import { ItemActions, remove } from '../components/config.tsx'
import { ResourceHealth } from './ResourceOrganization.tsx'

const resourceKinds = { url: 'URL', get file() { return tr('projects.localPath') }, get text() { return tr('projects.text') } }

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
    <p>{iteration ? tr('projects.iterationResourcesHint') : tr('projects.projectResourcesHint')}</p></div>
    <div className="action-row">
      {!frozen && <button className="button" onClick={onAddElement}><Plus size={15} />{tr('projects.addResource')}</button>}
      <button className="button" type="button" aria-expanded={elementsExpanded} aria-controls={elementsContentId}
        aria-label={tr('common.actionTarget', { action: elementsExpanded ? tr('tasks.collapse') : tr('tasks.expand'), target: elementsTitle })} onClick={onToggleElements}>
        {elementsExpanded ? <><ChevronUp size={14} />{tr('tasks.collapse')}</> : <><ChevronDown size={14} />{tr('tasks.expand')}</>}
      </button>
    </div>
  </div>
    {!!scoped.length && <ResourceHealth iterationId={iteration?.id} key={elementsScope} resources={scoped} frozen={frozen} />}
    <div id={elementsContentId} hidden={!elementsExpanded}>
      {resources.length ? <ul className="elements-grid">{resources.map(item => <li className="element-card" key={item.id}>
        <div className="element-card-heading">
          <div className="list-icon" aria-hidden="true">{item.kind === 'url' ? <Link2 size={17} /> : <FolderOpen size={17} />}</div>
          <strong className="element-card-name"><button type="button" className="element-card-edit" onClick={() => openElement(item)}
            aria-label={frozen ? tr('common.view', { name: item.name }) : tr('common.edit', { name: item.name })}>{item.name}</button></strong>
          {item.prompt && <div className="element-card-note">
            <button type="button" className="icon-button" aria-label={tr('tasks.viewDescription')} aria-describedby={`${elementsContentId}-note-${item.id}`}><BookOpen size={15} /></button>
            <div className="element-card-tooltip" role="tooltip" id={`${elementsContentId}-note-${item.id}`} tabIndex={0}>{item.prompt}</div>
          </div>}
        </div>
        {(item.module || item.tags?.length || item.relatedIds?.length || item.factKey) ? <small className="caption">
          {[item.module, item.tags?.join('、'), item.relatedIds?.length ? item.relatedIds.length + ' ' + tr('projects.links') : '', item.factKey].filter(Boolean).join(' · ')}
        </small> : null}
        {(item.factStatus || item.critical) && <small className={factWarnings.has(item.id) ? 'scope-conflict' : 'caption'}>
          {[item.critical && !retired(factItems.get(item.id) ?? item) && tr('projects.keyResource'), factNoteText(factItems.get(item.id) ?? item, factWarnings)].filter(Boolean).join(' · ')}
        </small>}
        <div className="element-card-value muted">{item.kind === 'url' ? <ExternalLink href={item.value}>{item.value}</ExternalLink> : item.value}</div>
        <div className="element-card-footer">
          <span className="caption">{Object.hasOwn(categoryLabels, item.category) ? categoryLabels[item.category] : item.category} · {resourceKinds[item.kind]}{item.fetch && item.kind === 'url' ? ' ' + tr('projects.readContent') : ''}</span>
          {!frozen && <ItemActions name={item.name} onDelete={() => remove('resources', item.id, refresh)} />}
        </div>
      </li>)}</ul> : <div className="panel-note">{tr('projects.addTextLinksOrFilesIn')}</div>}
    </div>
  </section>
}
