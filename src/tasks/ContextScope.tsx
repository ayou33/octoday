import { tr } from '../i18n/index.ts'
import { agentGuideModeLabels } from '../i18n/labels.ts'
import { effectiveFacts, factConflicts, factNote, retired } from '../../shared/facts.ts'
import { agentGuides, apiGuideSourceRestricted, resourceUse, sharedGuideScope } from '../../shared/agent-guides.ts'
import type { Dispatch, Iteration, Project, Resource, Stage } from '../../shared/contracts.ts'
import { resourceConflicts, sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { Check } from '../components/ui.tsx'

type ScopeStage = Pick<Stage, 'name' | 'allResources' | 'resourceIds'> & { api: boolean; promptOverride?: string }
type ScopeTask = Pick<Dispatch, 'readOnly' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds'>
const labels = { get auto() { return tr('tasks.sendInitially') }, get 'on-demand'() { return tr('tasks.onDemand') }, get excluded() { return tr('tasks.excluded') } }

export function ContextScope({ project, iteration, resources, stages, task, edit }: {
  project: Project; iteration?: Iteration; resources: Resource[]; stages: ScopeStage[]; task: ScopeTask; edit?: (value: ScopeTask) => void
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
  const groups = [
    { level: 'project', title: iteration ? tr('tasks.inheritedFromProject') : tr('projects.projectResources'), resources: resources.filter(resource => !resource.iterationId) },
    { level: 'iteration', title: tr('tasks.iterationResources'), resources: resources.filter(resource => resource.iterationId) },
  ] as const
  return <details className="event-item">
    <summary>{cloud ? tr('tasks.providerApiContext') : tr('tasks.resourceSourcesAndStages')} · {resources.length + guides.length} {tr('experiences.items')}</summary>
    <div className="scope-body">
      {cloud && <p className="caption">{tr('tasks.apiStagesReceiveTheGoalContext')}</p>}
      {cloud && edit && !task.readOnly && project.apiFiles !== false && <Check checked={usesProjectFiles(project, task)}
        onChange={value => edit({ ...task, apiFiles: value })}>{tr('tasks.allowApiWorkspaceAccessAndEdits')}</Check>}
      {cloud && <p className="caption">{task.readOnly ? tr('tasks.onDemandReadsOnly') : usesProjectFiles(project, task)
        ? tr('tasks.workspaceAccessIsOnDemandWrites')
        : tr('tasks.onlyLinkedFilesCanBeRead')}</p>}
      {groups.map(({ level, title, resources: elements }) => {
        const guide = guides.find(item => item.level === level)
        if (!guide && !elements.length) return null
        return <section className="scope-group" key={level} aria-label={title}>
          <div className="scope-group-header">
            <h3>{title}</h3>
            {guide && <details className="resource-detail scope-guide">
              <summary>{guide.label} · {agentGuideModeLabels[guide.mode]}</summary>
              <p className="caption">{stages.map(stage => `${stage.name} · ${stage.api && !apiScope[level]?.agentGuide
                ? tr('tasks.excludedGuideHint') : stage.promptOverride || (guide.path && stage.api) ? tr('tasks.availableFromTheIndex') : guide.path ? tr('tasks.sendFilePath') : tr('tasks.sendInitially')}`).join('、')}</p>
              <pre>{guide.path ?? guide.text}</pre>
            </details>}
            {guide?.mode === 'guide-first' && <p className="caption">{tr('tasks.stagesWithThisGuideReadFrom')}{level === 'iteration'
              ? tr('tasks.inheritedIterationHint')
              : tr('tasks.projectResources')}</p>}
          </div>
          {!!elements.length && <div className="table-scroll"><table className="scope-table">
            <thead><tr><th scope="col">{tr('tasks.resource')}</th><th scope="col">{tr('tasks.stages')}</th>{cloud && <th scope="col">{tr('tasks.apiDelivery')}</th>}</tr></thead>
            <tbody>{elements.map(resource => {
              const use = (stage: ScopeStage) => resourceUse(perStage.get(stage)?.get(resource.id) ?? resource, stage.api ? apiScope : scope, stage, task)
              const included = stages.filter(stage => use(stage) !== 'unselected')
              const extra = !!task.extraResourceIds?.includes(resource.id)
              return <tr key={resource.id}><td><strong>{resource.name}</strong>
                <small>{resource.category}</small>
                {resource.critical && !retired(resource) && <small>{tr('projects.keyResource')}</small>}
                {resource.factStatus && <small className={facts.has(resource.id) ? 'scope-conflict' : ''}>{factNote(resource, facts)}</small>}
                {conflicts.has(resource.id) && <small className="scope-conflict">{tr('tasks.resourcesShareANameButDiffer')}</small>}
              </td><td>{included.map((stage, index) => {
                const onDemand = use(stage) === 'on-demand'
                return <small className="scope-stage" key={index}>{stage.name}{' '}
                  <span className={`chip ${onDemand ? 'scope-use-on-demand' : 'scope-use-included'}`}>
                    {onDemand && !retired(resource) && perStage.get(stage)?.get(resource.id)?.factStatus === 'superseded'
                      ? tr('tasks.supersededInThisStage') : onDemand ? tr('tasks.onDemand') : stage.allResources && !extra ? tr('tasks.default') : tr('tasks.selected')}
                  </span>
                </small>
              })}
                {!included.length && <small>{tr('tasks.notSelected')}</small>}
                {edit && !task.readOnly && (extra || stages.some(stage => use(stage) !== 'included')) && <Check checked={extra}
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
            })}</tbody>
          </table></div>}
        </section>
      })}
    </div>
  </details>
}
