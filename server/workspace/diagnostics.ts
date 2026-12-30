import { workspaceTools } from '../../shared/workspace-tools.ts'
import { workspaceRegisteredToolNames } from './mcp.ts'
import type { WorkspaceDiagnostic, WorkspaceLocalCheck, WorkspaceMcpSetup, WorkspaceSharing } from '../../shared/workspaces.ts'
import { HttpError } from '../errors.ts'
import type { Store } from '../storage/index.ts'
import { latestWorkspaceCall } from './calls.ts'
import { workspaceContext, workspaceOverview } from './context.ts'
import { resolveWorkspace } from './directories.ts'
import { projectFor, projectIterations, workspaceSharing, workspaceOption } from './sharing.ts'
import { samePath } from './util.ts'

type AutomaticStatus = { enabled: boolean; results: WorkspaceMcpSetup[] }

function errorCode(error: unknown, fallback: string) {
  return error instanceof HttpError && error.errorCode ? error.errorCode : fallback
}

export async function workspaceDiagnostics(store: Store, projectId: string, automatic: AutomaticStatus,
  options: { origin?: string } = {}): Promise<WorkspaceDiagnostic[]> {
  const project = projectFor(store, projectId)
  let serviceCheck: WorkspaceLocalCheck
  if (!options.origin) serviceCheck = { id: 'service', state: 'unverified', code: 'service_not_checked' }
  else {
    try {
      const response = await fetch(new URL('/api/workspace-status', options.origin), { signal: AbortSignal.timeout(1500), redirect: 'error' })
      serviceCheck = response.status < 500 ? { id: 'service', state: 'passed', code: 'service_responded' }
        : { id: 'service', state: 'failed', code: 'service_unreachable' }
    } catch { serviceCheck = { id: 'service', state: 'failed', code: 'service_unreachable' } }
  }
  const registeredTools = workspaceRegisteredToolNames()
  const sharing = await workspaceSharing(store, projectId)
  const settings = store.workspaceSettings(projectId)
  const iterations = projectIterations(store, projectId)
  const configured = sharing.enabled || settings.autoMcp === true
  const staleDirectory = !!settings.directory && !sharing.workspaces.some(item => samePath(item.directory, settings.directory!))
  const results: WorkspaceDiagnostic[] = []
  for (const workspace of sharing.workspaces) {
    const checks: WorkspaceLocalCheck[] = [{ ...serviceCheck }]
    let directoryReady = true
    try { await resolveWorkspace(project, workspace.directory, true) }
    catch (error) { directoryReady = false; checks.push({ id: 'directory', state: 'failed', code: errorCode(error, 'directory_invalid') }) }
    if (directoryReady) checks.push({ id: 'directory', state: 'passed', code: 'directory_ready' })

    const option = workspaceOption(settings, workspace.directory, iterations)
    let scope: WorkspaceDiagnostic['scope'] = 'follow'
    let iterationId: string | undefined
    if (option.configuredIterationId === null) {
      scope = 'project-only'
      checks.push({ id: 'iteration', state: 'passed', code: 'project_only' })
    } else if (typeof option.configuredIterationId === 'string') {
      const fixed = iterations.find(item => item.id === option.configuredIterationId)
      if (!fixed) {
        scope = 'missing-iteration'
        checks.push({ id: 'iteration', state: 'failed', code: 'iteration_missing' })
      } else {
        scope = 'fixed'
        iterationId = fixed.id
        checks.push({ id: 'iteration', state: 'passed', code: 'fixed_iteration' })
      }
    } else {
      const active = iterations.find(item => item.active)
      iterationId = active?.id
      checks.push({ id: 'iteration', state: 'passed', code: active ? 'follow_active' : 'no_active' })
    }

    const bindable = configured && directoryReady && !staleDirectory
    checks.push({ id: 'binding', state: bindable ? 'passed' : configured ? 'failed' : 'unverified',
      code: bindable ? 'configured' : configured ? 'binding_unavailable' : 'not_configured' })

    if (!automatic.enabled) checks.push({ id: 'automatic', state: 'unverified', code: 'automatic_disabled' })
    else {
      const entries = automatic.results.filter(item => samePath(item.directory, workspace.directory))
      const issue = entries.find(item => item.issue)
      if (issue?.issue) checks.push({ id: 'automatic', state: 'failed', code: 'automatic_issue', detail: issue.issue })
      else if (entries.some(item => item.pending)) checks.push({ id: 'automatic', state: 'unverified', code: 'automatic_pending' })
      else if (entries.length) checks.push({ id: 'automatic', state: 'passed', code: 'automatic_ready' })
      else checks.push({ id: 'automatic', state: 'unverified', code: 'automatic_unverified' })
    }

    const manualCall = latestWorkspaceCall(store, projectId, workspace.directory, 'manual', 'ok')
    if (!sharing.mcpEnabled) checks.push({ id: 'manual', state: 'unverified', code: 'manual_not_configured' })
    else if (manualCall) checks.push({ id: 'manual', state: 'passed', code: 'manual_connection_verified' })
    else checks.push({ id: 'manual', state: 'unverified', code: 'manual_token_configured' })

    const expectedTools = Object.values(workspaceTools).map(item => item.name).sort()
    const toolsReady = expectedTools.every(name => registeredTools.includes(name))
    checks.push({ id: 'tools', state: toolsReady ? 'passed' : 'failed',
      code: toolsReady ? 'tools_available' : 'tools_missing' })

    try {
      const context = await workspaceContext(store, projectId, workspace.directory)
      workspaceOverview(context)
      checks.push({ id: 'context', state: 'passed', code: 'context_ready' })
    } catch (error) {
      checks.push({ id: 'context', state: 'failed', code: errorCode(error, 'context_failed') })
    }

    const last = latestWorkspaceCall(store, projectId, workspace.directory)
    const failed = checks.some(check => check.state === 'failed')
    const coreReady = ['service', 'directory', 'binding', 'iteration', 'tools', 'context']
      .every(id => checks.some(check => check.id === id && check.state === 'passed'))
    const channelReady = checks.some(check => (check.id === 'automatic' || check.id === 'manual') && check.state === 'passed')
    const ready = coreReady && channelReady
    results.push({
      directory: workspace.directory,
      ...(iterationId ? { iterationId } : {}),
      scope, configured,
      local: failed ? 'issue' : ready ? 'ready' : 'unverified',
      checks,
      actual: last ? {
        state: 'called', lastCallAt: last.at, source: last.source, outcome: last.outcome,
        ...(last.returnKind ? { returnKind: last.returnKind } : {}),
      } : { state: 'unverified' },
      external: 'unverified',
    })
  }
  return results
}

export async function workspaceSharingWithDiagnostics(store: Store, projectId: string, automatic: AutomaticStatus, options: { origin?: string } = {}) {
  const sharing: WorkspaceSharing = { ...await workspaceSharing(store, projectId), automatic }
  return { ...sharing, diagnostics: await workspaceDiagnostics(store, projectId, automatic, options) }
}
