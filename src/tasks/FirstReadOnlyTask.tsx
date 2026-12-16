import { useEffect, useState } from 'react'
import { Folder } from 'lucide-react'
import type { Engine, InstructionChoice, Iteration, LaunchCheckResult, Project, Run } from '../../shared/contracts.ts'
import type { ModelApiProfile } from '../../shared/prompt-optimizer.ts'
import { preferredReadOnlyEngine, readOnlyOptions, readOnlyWarning } from '../../shared/read-only.ts'
import { engineGuides } from '../../shared/engines.ts'
import { request } from '../api.ts'
import { EngineCommand } from '../components/EngineCommand.tsx'
import { Dialog, EditForm, ErrorLine, ExternalLink, Field, message } from '../components/ui.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import { previewSkillPathReadable } from '../rich-text/skill-readability.ts'
import { isSkill } from '../../shared/skills.ts'
import { taskGoalPayload } from './task-goal.ts'

const example = '请检查这个项目。用三点说明项目用途、如何启动和主要代码入口，并为每一点列出依据的文件路径。'

export function FirstReadOnlyTask({ project, iteration, directory, engines, modelApis = [], instructions, close, onStart }: {
  project: Project; iteration?: Iteration; directory?: string; engines: Engine[]; modelApis?: ModelApiProfile[]; instructions?: readonly InstructionChoice[]; close: () => void; onStart: (run: Run) => void
}) {
  const [requestId] = useState(() => crypto.randomUUID())
  const [goal, setGoal] = useState<RichTextValue>({ text: example, images: [] })
  const options = readOnlyOptions([...engines, ...modelApis], project)
  const [selection, setSelection] = useState(() => preferredReadOnlyEngine(engines)?.id ?? '')
  const selected = options.find(option => option.engine.id === selection && !option.reason)?.engine
  const engineId = selected?.id ?? ''
  const api = selected && 'hasApiKey' in selected ? selected : undefined
  const directoryForTask = directory ?? project.directory
  const instructionChoices = instructions?.map(item => isSkill(item)
    ? { ...item, pathReadable: previewSkillPathReadable(item, project, { engine: selected, directory: directoryForTask }) }
    : item)
  const [checkVersion, setCheckVersion] = useState(0)
  const [check, setCheck] = useState<{ key: string; result?: LaunchCheckResult; error?: string }>()
  const iterationId = iteration?.id ?? null
  const projectId = project.id
  const key = JSON.stringify([selected, projectId, iterationId, directory, checkVersion])
  const result = check?.key === key ? check.result : undefined
  const health = result?.firstReadOnlyHealth
  const warning = readOnlyWarning(selected)
  const ready = api ? result?.firstReadOnlyApi?.id === api.id && result.firstReadOnlyApi.model === api.model
    : !!health?.connected && (health.auth === 'ready' || (!!warning && health.auth === 'unknown')) && !!health.sessionReady
  const checking = !!engineId && check?.key !== key
  const guide = selected && 'provider' in selected && !('hasApiKey' in selected) ? engineGuides[selected.provider] : undefined

  function statusText() {
    if (!selected) return options.some(option => !option.reason) ? '请选择执行器' : '暂无可用的只读执行器，请检查配置'
    if (checking) return api ? '正在检查 API 配置…' : '正在检查 ' + selected.name + ' 连接…'
    if (api) return ready ? 'API 只读配置已就绪，尚未请求模型' : 'API 配置检查未通过'
    if (ready) return selected.name + (warning ? ' 已建立会话' : ' 只读会话已就绪') + (health?.auth === 'unknown' ? '，登录状态待确认' : '')
    if (health?.auth === 'required') return selected.name + ' 需要登录'
    return health && !health.installed ? '未找到 ' + selected.name + ' CLI' : '只读连接尚未就绪'
  }

  useEffect(() => {
    if (!engineId) return
    const controller = new AbortController()
    void request<LaunchCheckResult>('/runs/launch-check', 'POST', {
      requestId, projectId, iterationId, workspaceDirectory: directory, engineId, firstReadOnly: true,
    }, controller.signal).then(result => {
      if (!controller.signal.aborted) setCheck({ key, result })
    }, error => {
      if (!controller.signal.aborted) setCheck({ key, error: message(error) })
    })
    return () => controller.abort()
  }, [directory, engineId, iterationId, key, projectId, requestId])

  async function start() {
    if (!ready) throw new Error('请先通过所选执行器的只读检查')
    if (!goal.text.trim() && !goal.images.length) throw new Error('请输入任务目标')
    onStart(await request<Run>('/runs', 'POST', {
      requestId, projectId, iterationId, workspaceDirectory: directory, engineId,
      firstReadOnly: true, start: true, ...await taskGoalPayload(goal),
    }))
  }

  return <Dialog title="运行只读任务" onClose={close}>
    <EditForm onClose={close} onSubmit={start} submitLabel="开始只读任务" submitDisabled={!ready || !goal.text.trim() && !goal.images.length}>
      <div className="task-project">
        <div className="list-icon"><Folder size={18} /></div>
        <div><strong>{project.name} / {iteration?.name ?? '项目级任务'}</strong>
          <p className="mono path">{result?.directory ?? directory ?? project.directory}</p></div>
      </div>
      <Field label="执行器">
        <select value={engineId} onChange={event => setSelection(event.target.value)}>
          {!engineId && <option value="" disabled>请选择只读执行器</option>}
          {options.map(({ engine, reason, warning }) => <option key={engine.id} value={engine.id} disabled={!!reason}>
            {'hasApiKey' in engine ? '厂商 API' : '本机'} · {engine.name}{reason ? '（' + reason + '）' : warning && ' · 无法保证只读'}
          </option>)}
        </select>
      </Field>
      {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
      <p className="caption">{api
        ? '开始后会向厂商 API（' + api.model + '）发送任务内容、项目上下文及按需读取的文件内容。仅开放读取工具，不能写入文件。'
        : selected ? (warning ? '' : '使用本机只读沙箱。') + '任务内容及读取的代码可能会发送给所连接的模型服务。' : ''}
        只读任务拒绝额外授权，不运行项目测试命令，不自动读取登记的在线要素。</p>
      <div className="event-item scope-body">
        <strong role="status">{statusText()}</strong>
        <ErrorLine text={check?.key === key ? check.error ?? (api && !ready ? '请刷新页面并核对最新的 API 配置。' : !ready ? health?.message : undefined) ?? '' : ''} />
        {guide && health?.auth === 'required' && <EngineCommand label="在终端登录" command={guide.login} executable={guide.authExecutable ? undefined : health.executable} codexHome={health.codexHome} />}
        {!ready && !checking && <div className="action-row">
          {guide && !health?.installed && <ExternalLink href={guide.docs}>{guide.name} 安装说明</ExternalLink>}
          <a href="#/settings" target="_blank" rel="noreferrer">打开引擎与 API</a>
        </div>}
        {selected && <div className="action-row"><button type="button" className="button compact" disabled={checking}
          onClick={() => setCheckVersion(value => value + 1)}>重新检查</button></div>}
      </div>
      <RichTextInput label="任务目标" placeholder="填写希望检查的内容" value={goal} onChange={setGoal}
        instructions={instructionChoices} projectId={project.id} />
    </EditForm>
  </Dialog>
}
