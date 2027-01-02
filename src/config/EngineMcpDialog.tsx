import { Select } from '../components/Select.tsx'
import { useEffect, useRef, useState } from 'react'
import { FolderOpen, RefreshCw } from 'lucide-react'
import { EngineLogo } from '../components/BrandLogo.tsx'
import type { Engine, Catalog } from '../../shared/contracts.ts'
import type { McpReport } from '../../shared/engine-mcp.ts'
import { engineGuides, engineManagement } from '../../shared/engines.ts'
import { request } from '../api.ts'
import { ConfirmDialog, Dialog, Field, message } from '../components/ui.tsx'
import { currentLocale, tr } from '../i18n/index.ts'
import { EngineMcpOverview } from './EngineMcpOverview.tsx'
import { claudeTrustLabel, claudeResult, acpMismatch, labels, serviceDetails, configLabel, inventoryLabel, loginMessage } from './engine-mcp-overview.ts'
import './engine-mcp.css'

export function EngineMcpDialog({ engine: initial, engines, projects, initialProject, close }: {
  engine: Engine; engines: Engine[]; projects: Catalog['projects']; initialProject: string; close: () => void
}) {
  const [selected, setSelected] = useState(initial.id)
  const choices = engines.filter(item => engineManagement(item.provider).list === 'automatic')
  const engine = choices.find(item => item.id === selected) ?? initial
  const [overview, setOverview] = useState(false)
  const [projectId, setProjectId] = useState(initialProject)
  const [comparing, setComparing] = useState(false)
  const [report, setReport] = useState<McpReport>()
  const [busy, setBusy] = useState<string | null>('')
  const [error, setError] = useState('')
  const [checked, setChecked] = useState('')
  const [confirmCompare, setConfirmCompare] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const project = projects.find(item => item.id === projectId)
  const configKey = JSON.stringify(engine)
  const path = '/engines/' + encodeURIComponent(engine.id) + '/mcp'

  async function runInspect(server = '', compare = false) {
    setComparing(compare)
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(server)
    setError('')
    setChecked('')
    try {
      const login = server && report ? { server, directory: report.directory, scope: report.scope } : undefined
      const next = await request<McpReport>(path, 'POST', { projectId, login, compareScope: compare ? report?.scope : undefined }, controller.signal)
      if (!controller.signal.aborted) {
        setReport(next)
        setChecked(server)
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setReport(undefined)
        setError(message(failure))
      }
    } finally {
      if (!controller.signal.aborted) { setBusy(null); setComparing(false) }
    }
  }
  async function inspect(server = '', compare = false) {
    if (compare) {
      if (!report?.scope) return
      setConfirmCompare(true)
      return
    }
    await runInspect(server, false)
  }

  useEffect(() => {
    setReport(undefined)
    if (!overview) void runInspect()
    return () => active.current?.abort()
  }, [overview, projectId, project?.directory, path, configKey])

  const codex = engine.provider === 'codex'
  const ready = report?.servers.some(item => item.id === checked && item.status === 'ready')
  const notice = error || (comparing ? tr('config.claudeComparing') : busy ? tr('config.mcpWaiting', { server: busy }) : busy === '' ? tr('config.mcpChecking')
    : report?.loginIssue ? loginMessage(report.loginIssue) : checked ? tr(ready ? 'config.mcpSuccess' : 'config.mcpIncomplete', { server: checked }) : tr(codex ? 'config.codexHint' : engine.provider === 'claude' ? 'config.claudeMcpHint' : 'config.mcpHint'))
  const providerName = engineGuides[engine.provider].name
  const engineOptions = choices.map(item => {
    const label = engineGuides[item.provider].name
    return { value: item.id, label: item.name + (item.name !== label ? ` · ${label}` : ''), icon: <EngineLogo provider={item.provider} size={15} /> }
  })
  return <>
    <Dialog wide title={tr('config.cursorMcpTitle', { provider: providerName, name: engine.name })} note={tr('config.mcpScope')} onClose={close}>
    <div className="mcp-toolbar">
      <div className="mcp-engine-picker">
        <Select aria-label={tr('config.mcpEngine')} value={engine.id} disabled={!!busy && !overview}
          onValueChange={value => { setReport(undefined); setSelected(value) }} options={engineOptions} />
      </div>
      <div className="mcp-switch">
        <button className="button compact" aria-pressed={!overview} onClick={() => setOverview(false)}>{tr('config.mcpSingle')}</button>
        <button className="button compact" aria-pressed={overview} disabled={!overview && !!busy} onClick={() => setOverview(true)}>{tr('config.mcpOverview')}</button>
      </div>
    </div>
    {overview ? <EngineMcpOverview key={JSON.stringify([engine, projects.map(p => [p.id, p.directory])])} path={path} projects={projects}
      open={id => { setProjectId(id); setOverview(false) }} /> : <div className="dialog-body engine-mcp">
      <div className="mcp-controls">
        <Field label={tr('config.testDirectory')}>
          <Select value={projectId} disabled={!!busy} onChange={event => setProjectId(event.target.value)}>
            <option value="">{tr('config.workspaceDirectory')}</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <button className="button" disabled={busy !== null} onClick={() => void inspect()}>
          <RefreshCw size={14} className={busy === '' ? 'run-status-spinner' : undefined} aria-hidden />{tr('config.mcpCheck')}
        </button>
      </div>
      <div className="mcp-directory">
        <div className="mcp-directory-path">
          <FolderOpen size={14} aria-hidden="true" />
          <span className="ellipsis muted mono" title={report?.directory ?? project?.directory}>{report?.directory ?? project?.directory ?? '—'}</span>
        </div>
        <div className="mcp-notice" role="status" data-error={!!error || (!!checked && !ready)}>{notice}</div>
      </div>
      <div className="mcp-servers" aria-busy={busy !== null}>
        {report?.claude && <div className="mcp-summary">
          <div className="mcp-server-main">
            <strong>{claudeResult(report.claude)}</strong>
            {report.claude.cli === 'checked' && <small className="muted mcp-server-note">{tr('config.mcpTrust')} · {tr(report.trust?.state === 'required' ? 'config.mcpNeedsTrust' : 'config.mcpUnknown')} · {claudeTrustLabel(report.trust)}</small>}
          </div>
          <button className="button compact" disabled={busy !== null || report.claude.acp === 'blocked' || report.claude.acp === 'unsupported'}
            onClick={() => void inspect('', true)}>{tr('config.claudeCompare')}</button>
        </div>}
        {codex && report && <div className="mcp-summary mcp-summary--stack">
          <div className="mcp-server-main">
            <strong>{inventoryLabel(report)}</strong>
            {report.trust && <span className="status mcp-status" data-status={report.trust.state === 'trusted' ? 'ready' : report.trust.state === 'required' ? 'requires_authentication' : 'unknown'}>{configLabel(report.trust)} · {tr('config.mcpTrust')} · {tr(report.trust.state === 'trusted'
              ? 'config.mcpTrusted' : report.trust.state === 'required' ? 'config.mcpNeedsTrust' : 'config.mcpUnknown')}</span>}
          </div>
          {report.trust?.state !== 'trusted' && <small className="muted mcp-server-note">{tr('config.codexTrustHelp')}</small>}
        </div>}
        {report?.incomplete && report.inventory !== 'unsupported' && <p className="mcp-list-message muted">{tr('config.mcpPartial')}</p>}
        {!report?.incomplete && report?.servers.length === 0 && <p className="mcp-list-message muted">{tr('config.mcpEmpty')}</p>}
        {report?.servers.map(item => {
          const { id, status, authorization } = item
          const login = status === 'requires_authentication' && authorization === 'automatic'
          return <div className="mcp-server" key={id}>
            <div className="mcp-server-main">
              <strong className="mono" title={id}>{id}</strong>
              <span className="status mcp-status" data-status={status}>{report?.claude && 'CLI · '}{item.acpOnly ? tr('config.claudeAbsent') : tr(labels[status])}</span>
              {item.acpStatus && <span className="status mcp-status" data-status={item.acpStatus}>ACP · {item.acpStatus === 'absent' ? tr('config.claudeAbsent') : tr(labels[item.acpStatus])}</span>}
              {acpMismatch(item) && <strong className="status mcp-status" data-status="error">{tr('config.claudeMismatch')}</strong>}
              {(codex || item.tools !== undefined) && <small className="muted mcp-server-note">{serviceDetails(item, currentLocale().locale)}</small>}
              {status === 'requires_authentication' && !login && <small className="muted mcp-server-note">{tr(codex ? 'config.codexManual' : 'config.mcpManual')}</small>}
            </div>
            {login && <button className="button compact mcp-authorize" aria-label={tr('config.mcpAuthorizeServer', { server: id })}
              disabled={busy !== null} onClick={() => void inspect(id)}>{tr('config.mcpAuthorize')}</button>}
          </div>
        })}
      </div>
    </div>}
  </Dialog>
    {confirmCompare && <ConfirmDialog title={tr('config.claudeCompare')} description={tr('config.claudeConfirm', { directory: report?.directory ?? '' })}
      confirmLabel={tr('config.claudeCompare')} danger={false} busy={busy !== null}
      onClose={() => { if (busy === null) setConfirmCompare(false) }} onConfirm={() => { setConfirmCompare(false); void runInspect('', true) }} />}
  </>
}
