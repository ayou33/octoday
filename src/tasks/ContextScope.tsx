import { effectiveFacts, factConflicts, factNote, retired } from '../../shared/facts.ts'
import { agentGuideModeLabels, agentGuides, apiGuideSourceRestricted, resourceUse, sharedGuideScope } from '../../shared/agent-guides.ts'
import type { Dispatch, Iteration, Project, Resource, Stage } from '../../shared/contracts.ts'
import { resourceConflicts, sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { Check } from '../components/ui.tsx'

type ScopeStage = Pick<Stage, 'name' | 'allResources' | 'resourceIds'> & { api: boolean; promptOverride?: string }
type ScopeTask = Pick<Dispatch, 'readOnly' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds'>
const labels = { auto: '初始发送', 'on-demand': '按需读取', excluded: '已排除' }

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
    { level: 'project', title: iteration ? '继承自项目' : '项目要素', resources: resources.filter(resource => !resource.iterationId) },
    { level: 'iteration', title: '本迭代要素', resources: resources.filter(resource => resource.iterationId) },
  ] as const
  return <details className="event-item">
    <summary>{cloud ? '厂商 API 资料发送范围' : '要素来源与适用阶段'} · {resources.length + guides.length} 项</summary>
    <div className="scope-body">
      {cloud && <p className="caption">API 阶段发送任务目标、背景和阶段要求，也可能发送交接摘要、测试日志及上一阶段结果。排除要素后会略去这些衍生正文，仅保留适用的测试退出码。自定义提示词按保存内容发送。</p>}
      {cloud && edit && !task.readOnly && project.apiFiles !== false && <Check checked={usesProjectFiles(project, task)}
        onChange={value => edit({ ...task, apiFiles: value })}>允许 API 浏览及修改项目工作区</Check>}
      {cloud && <p className="caption">{task.readOnly ? '仅允许按需读取工作区文件。' : usesProjectFiles(project, task)
        ? '工作区文件按需访问，写入遵循任务授权。'
        : '仅按需读取已关联的文件要素。项目工作区工具已关闭。'}</p>}
      {groups.map(({ level, title, resources: elements }) => {
        const guide = guides.find(item => item.level === level)
        if (!guide && !elements.length) return null
        return <section className="scope-group" key={level} aria-label={title}>
          <div className="scope-group-header">
            <h3>{title}</h3>
            {guide && <details className="resource-detail scope-guide">
              <summary>{guide.label} · {agentGuideModeLabels[guide.mode]}</summary>
              <p className="caption">{stages.map(stage => `${stage.name} · ${stage.api && !apiScope[level]?.agentGuide
                ? '已排除，按常规使用同级要素' : stage.promptOverride || (guide.path && stage.api) ? '可从资料索引读取' : guide.path ? '传递文件路径' : '初始发送'}`).join('、')}</p>
              <pre>{guide.path ?? guide.text}</pre>
            </details>}
            {guide?.mode === 'guide-first' && <p className="caption">启用此指引的阶段，默认通过资料索引按需读取{level === 'iteration'
              ? '本迭代要素。继承的项目要素按项目设置和阶段范围使用。'
              : '项目要素。'}</p>}
          </div>
          {!!elements.length && <div className="table-scroll"><table className="scope-table">
            <thead><tr><th scope="col">要素</th><th scope="col">用于阶段</th>{cloud && <th scope="col">API 发送方式</th>}</tr></thead>
            <tbody>{elements.map(resource => {
              const use = (stage: ScopeStage) => resourceUse(perStage.get(stage)?.get(resource.id) ?? resource, stage.api ? apiScope : scope, stage, task)
              const included = stages.filter(stage => use(stage) !== 'unselected')
              const extra = !!task.extraResourceIds?.includes(resource.id)
              return <tr key={resource.id}><td><strong>{resource.name}</strong>
                <small>{resource.category}</small>
                {resource.critical && !retired(resource) && <small>关键资料</small>}
                {resource.factStatus && <small className={facts.has(resource.id) ? 'scope-conflict' : ''}>{factNote(resource, facts)}</small>}
                {conflicts.has(resource.id) && <small className="scope-conflict">同名要素内容不同，请核对适用范围</small>}
              </td><td>{included.map((stage, index) => {
                const onDemand = use(stage) === 'on-demand'
                return <small className="scope-stage" key={index}>{stage.name}{' '}
                  <span className={`chip ${onDemand ? 'scope-use-on-demand' : 'scope-use-included'}`}>
                    {onDemand && !retired(resource) && perStage.get(stage)?.get(resource.id)?.factStatus === 'superseded'
                      ? '本阶段已被替代' : onDemand ? '按需读取' : stage.allResources && !extra ? '默认使用' : '已选用'}
                  </span>
                </small>
              })}
                {!included.length && <small>未选用</small>}
                {edit && !task.readOnly && (extra || stages.some(stage => use(stage) !== 'included')) && <Check checked={extra}
                  onChange={checked => edit({ ...task, extraResourceIds: checked
                    ? [...(task.extraResourceIds ?? []), resource.id] : task.extraResourceIds?.filter(id => id !== resource.id) })}>
                  本任务追加此要素
                </Check>}
              </td>
                {cloud && <td>{stages.filter(stage => stage.api).map((stage, index) => {
                  const share = sharing(resource, task, stage)
                  const mode = share === 'auto' && (stage.promptOverride || use(stage) === 'on-demand') ? 'on-demand' : share
                  return <small key={index}>{stage.name} · {mode === 'auto' && resource.kind === 'url' && resource.fetch && stage.allResources && !extra && !resource.critical
                    ? '按相关性预读或按需读取' : labels[mode]}{resource.kind === 'url' && !resource.fetch && mode === 'auto' ? '链接' : ''}</small>
                })}
                  {edit && resource.apiShare !== 'excluded' && included.some(stage => stage.api) && <Check
                    checked={!task.apiExcluded?.includes(resource.id)} onChange={checked => edit({ ...task, apiExcluded: checked
                      ? task.apiExcluded?.filter(id => id !== resource.id) : [...(task.apiExcluded ?? []), resource.id] })}>本任务允许发送</Check>}
                </td>}
              </tr>
            })}</tbody>
          </table></div>}
        </section>
      })}
    </div>
  </details>
}
