import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { Cable } from 'lucide-react'
import type { Iteration, Project } from '../../shared/contracts.ts'
import type { WorkspaceSharing } from '../../shared/workspaces.ts'
import { request } from '../api.ts'
import { serverMessage } from '../i18n/server-errors.ts'
import { Dialog, DisclosureSummary, ErrorLine, Field, message } from '../components/ui.tsx'

type Connection = { instructions: string; config: object; cursorHooks: object }

export function WorkspaceSharingButton({ project, iterations }: { project: Project; iterations: Iteration[] }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Cable size={15} />{tr('projects.sharedContext')}</button>
    {open && <WorkspaceSharingDialog project={project} iterations={iterations} close={() => setOpen(false)} />}
  </>
}

function WorkspaceSharingDialog({ project, iterations, close }: { project: Project; iterations: Iteration[]; close: () => void }) {
  const [sharing, setSharing] = useState<WorkspaceSharing>()
  const [directory, setDirectory] = useState('')
  const [iteration, setIteration] = useState('auto')
  const [connection, setConnection] = useState<Connection>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const path = `/workspaces/${encodeURIComponent(project.id)}`
  const availableIteration = iteration === 'auto' || iteration === 'project' || iterations.some(item => item.id === iteration)

  useEffect(() => {
    let active = true
    void request<WorkspaceSharing>(path).then(value => {
      if (!active) return
      setSharing(value)
      setDirectory(value.directory)
      const configured = value.workspaces.find(item => item.directory === value.directory)?.configuredIterationId
      setIteration(configured === null ? 'project' : configured ?? 'auto')
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [path])

  function select(value: string) {
    const configured = sharing?.workspaces.find(item => item.directory === value)?.configuredIterationId
    setDirectory(value)
    setIteration(configured === null ? 'project' : configured ?? 'auto')
    setConnection(undefined)
    setStatus('')
  }

  async function save(connect: boolean) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const iterationId = iteration === 'auto' ? undefined : iteration === 'project' ? null : iteration
      const value = await request<WorkspaceSharing>(path, 'PUT', { directory, iterationId })
      setSharing(value)
      setStatus(tr('projects.workspaceSettingsSaved'))
      if (connect) {
        setConnection(await request<Connection>(`${path}/connection`, 'POST', { directory }))
        setSharing({ ...value, mcpEnabled: true })
      }
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function revoke() {
    setBusy(true)
    setError('')
    try {
      await request(`${path}/connection`, 'DELETE')
      setSharing(value => value && { ...value, mcpEnabled: false })
      setConnection(undefined)
      setStatus(tr('projects.projectMcpConnectionRevoked'))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function setAutomatic(enabled: boolean, install = false) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const automatic = await request<NonNullable<WorkspaceSharing['automatic']>>(`${path}/automatic`, 'PUT', { enabled, install })
      setSharing(value => value && { ...value, automatic })
      setStatus(enabled ? tr('projects.projectMcpSettingsChecked') : tr('projects.automaticSetupDisabled'))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  const automatic = sharing?.automatic
  const configs = automatic?.results.filter(item => item.directory === directory) ?? []
  const issues = configs.filter(item => item.issue)

  return <Dialog wide title={tr('projects.sharedContext')} note={tr('projects.workspaceSharingHint')} onClose={close}>
    <div className="dialog-body">
      {sharing ? <>
        <Field label={tr('workspace.workspace')}><select value={directory} disabled={busy} onChange={event => select(event.target.value)}>
          {sharing.workspaces.map(item => <option value={item.directory} key={item.directory}>{item.directory}</option>)}
        </select></Field>
        <Field label={tr('projects.sharedIteration')}><select value={iteration} disabled={busy} onChange={event => { setIteration(event.target.value); setStatus('') }}>
          <option value="auto">{tr('projects.followActiveIteration')}</option>
          <option value="project">{tr('projects.projectOnly')}</option>
          {!availableIteration && <option value={iteration}>{tr('projects.missingLinkedIteration')}</option>}
          {iterations.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></Field>
        <p className="caption">{tr('projects.newOctodayTasksDefaultToThis')}</p>
        {automatic && <>
          <div className="action-row">
            <strong>{tr('projects.projectMcp')}</strong>
            {automatic.enabled && configs.some(item => item.pending) && <button type="button" className="button compact" disabled={busy} onClick={() => void setAutomatic(true, true)}>{tr('projects.installUserMcp')}</button>}
            {automatic.enabled && <button type="button" className="button compact" disabled={busy} onClick={() => void setAutomatic(true)}>{tr('tasks.checkAgain')}</button>}
            <button type="button" className="button compact" disabled={busy} onClick={() => void setAutomatic(!automatic.enabled)}>
              {automatic.enabled ? tr('projects.disableAutomaticSetup') : tr('projects.enableAutomaticSetup')}
            </button>
          </div>
          {automatic.enabled && <p className="caption">{configs.length && !issues.length && !configs.some(item => item.pending)
            ? tr('projects.autoSetupComplete')
            : tr('projects.setupCheckHint')}</p>}
          {issues.map(item => <ErrorLine key={item.file} text={[item.file, serverMessage(item.issue ?? '')].filter(Boolean).join(' · ')} />)}
        </>}
        {connection && <>
          <Field label={tr('projects.localMcpSettings')} detail={tr('projects.mergeIntoUserSettingsAndEnable')}>
            <textarea className="mono" readOnly rows={9} value={JSON.stringify(connection.config, null, 2)} onFocus={event => event.target.select()} />
          </Field>
          <details className="optional-fields"><DisclosureSummary>{tr('projects.automaticLoading')}</DisclosureSummary><div className="optional-body">
            <Field label={tr('projects.cursorSessionHook')} detail={tr('projects.mergeIntoCursorHooksJsonTo')}>
              <textarea className="mono" readOnly rows={7} value={JSON.stringify(connection.cursorHooks, null, 2)} onFocus={event => event.target.select()} />
            </Field>
            <Field label={tr('projects.projectInstructions')} detail={tr('projects.addThisRuleToRefreshContext')}>
              <textarea readOnly rows={3} value={connection.instructions} onFocus={event => event.target.select()} />
            </Field>
          </div></details>
        </>}
      </> : !error && <p className="caption" role="status">{tr('projects.loadingWorkspace')}</p>}
      <ErrorLine text={error} />
      {status && <p className="caption" role="status">{status}</p>}
    </div>
    <div className="dialog-footer action-row">
      {sharing?.mcpEnabled && <button type="button" className="button" disabled={busy} onClick={() => void revoke()}>{tr('projects.revokeManualMcpConnection')}</button>}
      <button type="button" className="button" disabled={busy || !sharing || !availableIteration} onClick={() => void save(false)}>{tr('projects.saveWorkspaceSettings')}</button>
      <button type="button" className="button" disabled={busy || !sharing || !availableIteration} onClick={() => void save(true)}>{tr('projects.generateMcpConfiguration')}</button>
    </div>
  </Dialog>
}
