import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Engine, Catalog } from '../../shared/contracts.ts'
import { cursorMcpIdentifier } from '../../shared/cursor-mcp.ts'
import type { CursorMcpReport } from '../../shared/cursor-mcp.ts'
import { request } from '../api.ts'
import { Dialog, Field, message } from '../components/ui.tsx'
import { tr } from '../i18n/index.ts'
import { CursorMcpOverview } from './CursorMcpOverview.tsx'
import { labels } from './cursor-mcp-overview.ts'
import './cursor-mcp.css'

export function CursorMcpDialog({ engine, projects, initialProject, close }: {
  engine: Engine; projects: Catalog['projects']; initialProject: string; close: () => void
}) {
  const [overview, setOverview] = useState(false)
  const [projectId, setProjectId] = useState(initialProject)
  const [report, setReport] = useState<CursorMcpReport>()
  const [busy, setBusy] = useState<string | null>('')
  const [error, setError] = useState('')
  const [checked, setChecked] = useState('')
  const active = useRef<AbortController | undefined>(undefined)
  const project = projects.find(item => item.id === projectId)
  const path = '/engines/' + encodeURIComponent(engine.id) + '/mcp'

  async function inspect(server = '') {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(server)
    setError('')
    setChecked('')
    try {
      const login = server && report ? { server, directory: report.directory } : undefined
      const next = await request<CursorMcpReport>(path, 'POST', { projectId, login }, controller.signal)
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
      if (!controller.signal.aborted) setBusy(null)
    }
  }
  useEffect(() => {
    setReport(undefined)
    if (!overview) void inspect()
    return () => active.current?.abort()
  }, [overview, projectId, project?.directory, path])

  const ready = report?.servers.some(item => item.id === checked && item.status === 'ready')
  const notice = error || (busy ? tr('config.mcpWaiting', { server: busy }) : busy === '' ? tr('config.mcpChecking')
    : checked ? tr(ready ? 'config.mcpSuccess' : 'config.mcpIncomplete', { server: checked }) : tr('config.mcpHint'))
  return <Dialog wide title={tr('config.cursorMcpTitle', { name: engine.name })} note={tr('config.mcpScope')} onClose={close}>
    <div className="mcp-switch">
      <button className="button compact" aria-pressed={!overview} onClick={() => setOverview(false)}>{tr('config.mcpSingle')}</button>
      <button className="button compact" aria-pressed={overview} disabled={!overview && !!busy} onClick={() => setOverview(true)}>{tr('config.mcpOverview')}</button>
    </div>
    {overview ? <CursorMcpOverview path={path} projects={projects}
      open={id => { setProjectId(id); setOverview(false) }} /> : <div className="dialog-body cursor-mcp">
      <div className="mcp-controls">
        <Field label={tr('config.testDirectory')}>
          <select value={projectId} disabled={!!busy} onChange={event => setProjectId(event.target.value)}>
            <option value="">{tr('config.workspaceDirectory')}</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </Field>
        <button className="button" disabled={busy !== null} onClick={() => void inspect()}>
          <RefreshCw size={14} aria-hidden />{tr('config.mcpCheck')}
        </button>
      </div>
      <div className="mcp-directory">
        <div className="ellipsis muted mono" title={report?.directory ?? project?.directory}>{report?.directory ?? project?.directory ?? '—'}</div>
        <div className="mcp-notice" role="status" data-error={!!error || (!!checked && !ready)}>{notice}</div>
      </div>
      <div className="mcp-servers" aria-busy={busy !== null}>
        {report?.servers.length === 0 && <p className="muted">{tr('config.mcpEmpty')}</p>}
        {report?.servers.map(({ id, status }) => {
          const login = status === 'requires_authentication' && cursorMcpIdentifier.test(id)
          return <div className="mcp-server" key={id}>
            <div className="mcp-server-main">
              <strong className="mono" title={id}>{id}</strong>
              <span className="mcp-status" data-status={status}>{tr(labels[status])}</span>
              {status === 'requires_authentication' && !login && <small className="muted mcp-server-note">{tr('config.mcpManual')}</small>}
            </div>
            {login && <button className="button compact mcp-authorize" aria-label={tr('config.mcpAuthorizeServer', { server: id })}
              disabled={busy !== null} onClick={() => void inspect(id)}>{tr('config.mcpAuthorize')}</button>}
          </div>
        })}
      </div>
    </div>}
  </Dialog>
}
