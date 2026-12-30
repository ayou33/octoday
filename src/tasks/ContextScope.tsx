import { tr } from '../i18n/index.ts'
import { agentGuideModeLabels, factNoteText, resourceIssueText } from '../i18n/labels.ts'
import { effectiveFacts, factConflicts, resourceIssues, retired } from '../../shared/facts.ts'
import { agentGuides, apiGuideSourceRestricted, resourceUse, sharedGuideScope } from '../../shared/agent-guides.ts'
import type { ReactNode } from 'react'
import type { Dispatch, Iteration, Project, Resource, Stage } from '../../shared/contracts.ts'
import { requiresAuthentication, resourceConflicts, sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { Check, FoldChevron } from '../components/ui.tsx'

type ScopeStage = Pick<Stage, 'name' | 'allResources' | 'resourceIds'> & { api: boolean; promptOverride?: string }
type ScopeTask = Pick<Dispatch, 'readOnly' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds'>
const labels = { get auto() { return tr('tasks.sendInitially') }, get 'on-demand'() { return tr('tasks.onDemand') }, get excluded() { return tr('tasks.excluded') } }

export function ContextScope({ project, iteration, resources, stages, task, edit, actions, onEditResource, editableResource, embedded }: {
  project: Project; iteration?: Iteration; resources: Resource[]; stages: ScopeStage[]; task: ScopeTask; edit?: (value: ScopeTask) => void
  actions?: Partial<Record<'project' | 'iteration', ReactNode>>; onEditResource?: (resource: Resource) => void
  editableResource?: (resource: Resource) => boolean; embedded?: boolean
}) {
  const cloud = stages.some(stage => stage.api)
  const conflicts = resourceConflicts(resources.filter(item => !item.factStatus))
  const facts = factConflicts(effectiveFacts(resources))
  const scope = { project, iteration }
  const apiScope = cloud ? sharedGuideScope(scope, resources, resource => apiGuideSourceRestricted(resource, task)) : scope
  const perStage = new Map(stages.map(stage => [stage, new Map(effectiveFacts(resources, item =>
    resourceUse(item, stage.api ? apiScope : scope, stage, task) === 'included' &&
      (!stage.api || sharing(item, task, stage) === 'auto')).map(item => [item.id, item]))]))
  const guides = agentGuides(scope)
  const issues = new Set(resourceIssues(resources).filter(issue => issue.code !== 'missing_classification').map(issue => issue.item.id))
  const groups = [
    { level: 'project', title: iteration ? tr('tasks.inheritedFromProject') : tr('projects.projectResources'), resources: resources.filter(resource => !resource.iterationId) },
    { level: 'iteration', title: tr('tasks.iterationResources'), resources: resources.filter(resource => resource.iterationId) },
  ] as const
  const visibleGroups = groups.map(group => ({
    ...group,
    guide: guides.find(item => item.level === group.level),
    action: actions?.[group.level],
  })).filter(group => group.guide || group.resources.length || group.action)
  const scopeBody = <div className="scope-body">
      {cloud && <p className="caption">{tr('tasks.apiStagesReceiveTheGoalContext')}</p>}
      {cloud && edit && !task.readOnly && project.apiFiles !== false && <Check checked={usesProjectFiles(project, task)}
        onChange={value => edit({ ...task, apiFiles: value })}>{tr('tasks.allowApiWorkspaceAccessAndEdits')}</Check>}
      {cloud && <p className="caption">{task.readOnly ? tr('tasks.onDemandReadsOnly') : usesProjectFiles(project, task)
        ? tr('tasks.workspaceAccessIsOnDemandWrites')
        : tr('tasks.onlyLinkedFilesCanBeRead')}</p>}
      {!!visibleGroups.length && <div className="table-scroll"><table className="scope-table scope-sources-table">
        <thead><tr><th scope="col">{tr('tasks.resource')}</th><th scope="col">{tr('tasks.stages')}</th>{cloud && <th scope="col">{tr('tasks.apiDelivery')}</th>}</tr></thead>
        {visibleGroups.map(({ level, title, resources: elements, guide, action }) => <tbody className="scope-group" key={level}>
          <tr className="scope-group-row">
            <th colSpan={cloud ? 3 : 2} scope="colgroup">
              <div className="scope-group-heading">
                <h3>{title}</h3>
                {action && <span className="context-summary-actions">{action}</span>}
              </div>
              {guide && <details className="resource-detail scope-guide">
                <summary>{guide.label} · {agentGuideModeLabels[guide.mode]}<FoldChevron /></summary>
                <p className="caption">{stages.map(stage => `${stage.name} · ${stage.api && !apiScope[level]?.agentGuide
                  ? tr('tasks.excludedGuideHint') : stage.promptOverride || (guide.path && stage.api) ? tr('tasks.availableFromTheIndex') : guide.path ? tr('tasks.sendFilePath') : tr('tasks.sendInitially')}`).join('、')}</p>
                <pre>{guide.path ?? guide.text}</pre>
              </details>}
              {guide?.mode === 'guide-first' && <p className="caption">{tr('tasks.stagesWithThisGuideReadFrom')}{level === 'iteration'
                ? tr('tasks.inheritedIterationHint')
                : tr('tasks.projectResources')}</p>}
            </th>
          </tr>
          {elements.map(resource => {
            const use = (stage: ScopeStage) => resourceUse(perStage.get(stage)?.get(resource.id) ?? resource, stage.api ? apiScope : scope, stage, task)
            const included = stages.filter(stage => use(stage) !== 'unselected')
            const extra = !!task.extraResourceIds?.includes(resource.id)
            const keyResource = resource.critical && !retired(resource)
            return <tr key={resource.id}>
              <td>
                <div className="scope-resource-head">
                  <strong>{resource.name}</strong>
                  {(resource.category || keyResource) && <span className="scope-resource-tags">
                    {resource.category && <span className="scope-tag">{resource.category}</span>}
                    {keyResource && <span className="scope-tag scope-tag--key">{tr('projects.keyResource')}</span>}
                  </span>}
                </div>
                {resource.factStatus && <p className={facts.has(resource.id) ? 'scope-note scope-conflict' : 'scope-note'}>{factNoteText(resource, facts)}</p>}
                {conflicts.has(resource.id) && <p className="scope-note scope-conflict">{tr('tasks.resourcesShareANameButDiffer')}</p>}
                {onEditResource && (editableResource?.(resource) ?? true) && <div className="scope-resource-actions">
                  <button type="button" className={`button compact${issues.has(resource.id) ? ' scope-issue-action' : ''}`}
                    onClick={() => onEditResource(resource)}>{issues.has(resource.id) ? tr('tasks.reviewSource') : tr('tasks.editSource')}</button>
                </div>}
              </td>
              <td>{included.map((stage, index) => {
                const onDemand = use(stage) === 'on-demand'
                const defaultUse = !onDemand && stage.allResources && !extra
                return <small className="scope-stage" key={index}>{stage.name}{' '}
                  <span className={`chip ${onDemand ? 'scope-use-on-demand' : defaultUse ? 'scope-use-default' : 'scope-use-included'}`}>
                    {onDemand && !retired(resource) && perStage.get(stage)?.get(resource.id)?.factStatus === 'superseded'
                      ? tr('tasks.supersededInThisStage') : onDemand ? tr('tasks.onDemand') : defaultUse ? tr('tasks.default') : tr('tasks.selected')}
                  </span>
                </small>
              })}
                {!included.length && <small>{tr('tasks.notSelected')}</small>}
                {edit && !task.readOnly && (extra || stages.some(stage => use(stage) === 'unselected' || (!requiresAuthentication(resource) && use(stage) !== 'included'))) && <Check checked={extra}
                  onChange={checked => edit({ ...task, extraResourceIds: checked
                    ? [...(task.extraResourceIds ?? []), resource.id] : task.extraResourceIds?.filter(id => id !== resource.id) })}>
                  {tr('tasks.includeForThisTask')} </Check>}
              </td>
                {cloud && <td>{stages.filter(stage => stage.api).map((stage, index) => {
                  const share = sharing(resource, task, stage)
                  const mode = share === 'auto' && (stage.promptOverride || use(stage) === 'on-demand') ? 'on-demand' : share
                  return <small key={index}>{stage.name} · {mode === 'auto' && resource.kind === 'url' && resource.fetch && stage.allResources && !extra && !resource.critical
                    ? tr('tasks.preloadByRelevanceOrReadOn') : labels[mode]}{resource.kind === 'url' && !resource.fetch && mode === 'auto' ? tr('tasks.link') : ''}</small>
                })}
                  {edit && resource.apiShare !== 'excluded' && included.some(stage => stage.api) && <Check
                    checked={!task.apiExcluded?.includes(resource.id)} onChange={checked => edit({ ...task, apiExcluded: checked
                      ? task.apiExcluded?.filter(id => id !== resource.id) : [...(task.apiExcluded ?? []), resource.id] })}>{tr('tasks.allowSendingForThisTask')}</Check>}
                </td>}
            </tr>
          })}
        </tbody>)}
      </table></div>}
    </div>
  if (embedded) return <div className="scope-embedded">
    <strong className="scope-embedded-title">{cloud ? tr('tasks.providerApiContext') : tr('tasks.resourceSourcesAndStages')} · {resources.length + guides.length} {tr('experiences.items')}</strong>
    {scopeBody}
  </div>
  return <details className="event-item">
    <summary>
      <span>{cloud ? tr('tasks.providerApiContext') : tr('tasks.resourceSourcesAndStages')} · {resources.length + guides.length} {tr('experiences.items')}</span>
      <FoldChevron />
    </summary>
    {scopeBody}
  </details>
}
