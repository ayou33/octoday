import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { Folder } from 'lucide-react'
import type { Engine, InstructionChoice, Iteration, LaunchCheckResult, Project, Run } from '../../shared/contracts.ts'
import type { ModelApiProfile } from '../../shared/prompt-optimizer.ts'
import { preferredReadOnlyEngine, readOnlyOptions, readOnlyWarning } from '../i18n/read-only.ts'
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
    if (!selected) return options.some(option => !option.reason) ? tr('tasks.chooseAnExecutor') : tr('tasks.readOnlyUnavailable')
    if (checking) return api ? tr('tasks.checkingApiSettings') : tr('tasks.checking') + ' ' + selected.name + ' ' + tr('tasks.connection')
    if (api) return ready ? tr('tasks.readOnlyApiReadyNoModel') : tr('tasks.apiCheckFailed')
    if (ready) return selected.name + (warning ? ' ' + tr('tasks.sessionEstablished') : ' ' + tr('tasks.readOnlySessionReady')) + (health?.auth === 'unknown' ? tr('tasks.signInStatusUnknown') : '')
    if (health?.auth === 'required') return selected.name + ' ' + tr('tasks.requiresSignIn')
    return health && !health.installed ? tr('tasks.notFound') + ' ' + selected.name + ' CLI' : tr('tasks.readOnlyConnectionUnavailable')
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
    if (!ready) throw new Error(tr('tasks.completeTheReadOnlyCheckFirst'))
    if (!goal.text.trim() && !goal.images.length) throw new Error(tr('tasks.enterATaskGoal'))
    onStart(await request<Run>('/runs', 'POST', {
      requestId, projectId, iterationId, workspaceDirectory: directory, engineId,
      firstReadOnly: true, start: true, ...await taskGoalPayload(goal),
    }))
  }

  return <Dialog title={tr('projects.runReadOnlyTask')} onClose={close}>
    <EditForm onClose={close} onSubmit={start} submitLabel={tr('tasks.startReadOnlyTask')} submitDisabled={!ready || !goal.text.trim() && !goal.images.length}>
      <div className="task-project">
        <div className="list-icon"><Folder size={18} /></div>
        <div><strong>{project.name} / {iteration?.name ?? tr('tasks.projectTask')}</strong>
          <p className="mono path">{result?.directory ?? directory ?? project.directory}</p></div>
      </div>
      <Field label={tr('tasks.executor')}>
        <select value={engineId} onChange={event => setSelection(event.target.value)}>
          {!engineId && <option value="" disabled>{tr('tasks.chooseAReadOnlyExecutor')}</option>}
          {options.map(({ engine, reason, warning }) => <option key={engine.id} value={engine.id} disabled={!!reason}>
            {'hasApiKey' in engine ? tr('common.providerApis') : tr('tasks.local')} · {engine.name}{reason ? '（' + reason + '）' : warning && ' ' + tr('tasks.readOnlyAccessNotGuaranteed')}
          </option>)}
        </select>
      </Field>
      {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
      <p className="caption">{api
        ? tr('tasks.theProviderApi') + api.model + tr('tasks.apiDisclosureSuffix')
        : selected ? (warning ? tr('tasks.taskContentAndCodeMayBe') : tr('tasks.readOnlyWarning')) : ''}
        {tr('tasks.readOnlyRestrictions')}</p>
      <div className="event-item scope-body">
        <strong role="status">{statusText()}</strong>
        <ErrorLine text={check?.key === key ? check.error ?? (api && !ready ? tr('tasks.refreshThePageAndCheckThe') : !ready ? health?.message : undefined) ?? '' : ''} />
        {guide && health?.auth === 'required' && <EngineCommand label={tr('tasks.signInFromATerminal')} command={guide.login} executable={guide.authExecutable ? undefined : health.executable} codexHome={health.codexHome} />}
        {!ready && !checking && <div className="action-row">
          {guide && !health?.installed && <ExternalLink href={guide.docs}>{guide.name} {tr('tasks.installationGuide')}</ExternalLink>}
          <a href="#/settings" target="_blank" rel="noreferrer">{tr('tasks.openEnginesAndApis')}</a>
        </div>}
        {selected && <div className="action-row"><button type="button" className="button compact" disabled={checking}
          onClick={() => setCheckVersion(value => value + 1)}>{tr('tasks.checkAgain')}</button></div>}
      </div>
      <RichTextInput label={tr('tasks.taskGoal')} placeholder={tr('tasks.whatWouldYouLikeToCheck')} value={goal} onChange={setGoal}
        instructions={instructionChoices} projectId={project.id} />
    </EditForm>
  </Dialog>
}
