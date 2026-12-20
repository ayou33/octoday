import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Project } from '../../shared/contracts.ts'
import type { CursorMcpSnapshot } from '../../shared/cursor-mcp.ts'
import { cursorMcpIdentifier } from '../../shared/cursor-mcp.ts'
import { request } from '../api.ts'
import { currentLocale, tr } from '../i18n/index.ts'
import { message } from '../components/ui.tsx'
import { checkInPairs, hasMcpIssue, labels } from './cursor-mcp-overview.ts'

type Snapshot = CursorMcpSnapshot
type Props = {
  path: string; projects: Project[]; open: (id: string) => void
}

export function CursorMcpOverview({ path, projects, open }: Props) {
  const [rows, setRows] = useState(new Map<string, Snapshot>())
  const [service, setService] = useState('')
  const [issues, setIssues] = useState(false)
  const [archived, setArchived] = useState(false)
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<{ total: number; done: number }>()
  const [checking, setChecking] = useState(new Set<string>())
  const active = useRef<AbortController | undefined>(undefined)
  const scope = projects.filter(p => archived || !p.archivedAt)
  const snapshot = (p: Project) => {
    const row = rows.get(p.id)
    return row?.directory === p.directory ? row : undefined
  }
  const services = [...new Set(scope.flatMap(p => snapshot(p)?.servers.map(item => item.id) ?? []))].sort()
  const selected = services.includes(service) ? service : ''
  const columns = selected ? [selected] : services
  const visible = scope.filter(p => !issues || hasMcpIssue(snapshot(p), selected))
  const locale = currentLocale().locale
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  const shortTimestamp = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    void request<Snapshot[]>(path, 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setRows(new Map(data.map(row => [row.projectId, row])))
    }).catch(error => {
      if (!controller.signal.aborted) setNotice(message(error))
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false)
    })
    return () => active.current?.abort()
  }, [path])

  async function refresh(targets: Project[], server?: string) {
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setBusy(true)
    setNotice(server ? tr('config.mcpWaiting', { server }) : '')
    setProgress(server ? undefined : { done: 0, total: targets.length })
    const results = new Map<string, Snapshot>()
    try {
      await checkInPairs(targets, signal, async project => {
        const projectId = project.id
        setChecking(prev => new Set(prev).add(projectId))
        try {
          const login = server ? { server, directory: project.directory } : undefined
          const row = await request<Snapshot>(path, 'POST', { projectId, login, checkTrust: !server }, signal)
          if (signal.aborted) return
          results.set(projectId, row)
          if (server) {
            const ready = row.servers.some(s => s.id === server && s.status === 'ready')
            setNotice(tr(ready ? 'config.mcpSuccess' : 'config.mcpIncomplete', { server }))
          }
        } catch (error) {
          if (signal.aborted) return
          setNotice(message(error))
          if (!server) results.set(projectId, {
            directory: project.directory, projectId, servers: [], failed: true, checkedAt: Date.now(),
          })
        } finally {
          if (!signal.aborted) {
            setChecking(prev => { const next = new Set(prev); next.delete(projectId); return next })
            setProgress(prev => prev && { ...prev, done: prev.done + 1 })
          }
        }
      })
    } finally {
      if (active.current === controller) {
        // Update the matrix once so new columns and filtered rows don't move during a batch.
        setRows(prev => new Map([...prev, ...results]))
        setChecking(new Set())
        setProgress(undefined)
        setBusy(false)
      }
    }
  }

  return <div className="dialog-body cursor-mcp mcp-overview">
    <div className="mcp-filters">
      <select aria-label={tr('config.mcpService')} value={selected} disabled={busy} onChange={e => setService(e.target.value)}>
        <option value="">{tr('config.mcpAll')}</option>
        {services.map(id => <option key={id} value={id}>{id}</option>)}
      </select>
      <label className="checkbox"><input type="checkbox" checked={issues} disabled={busy}
        onChange={e => setIssues(e.target.checked)} />{tr('config.mcpIssues')}</label>
      <label className="checkbox"><input type="checkbox" checked={archived} disabled={busy}
        onChange={e => { setArchived(e.target.checked); setService('') }} />{tr('config.mcpArchived')}</label>
      {progress ? <button className="button compact" onClick={() => active.current?.abort()}>{tr('common.cancel')}</button>
        : <button className="button compact" disabled={busy || !visible.length} onClick={() => void refresh(visible)}>
          {tr('config.mcpBatch')}</button>}
    </div>
    <div role="status" className="mcp-notice">{progress ? tr('config.mcpProgress', {
      done: progress.done.toLocaleString(locale), total: progress.total.toLocaleString(locale),
    }) : notice || tr(busy ? 'config.mcpChecking' : 'config.mcpCached')}</div>
    <div className="mcp-matrix">
      <table aria-label={tr('config.mcpOverview')}>
        <thead><tr>
          <th>{tr('projects.project')}</th><th>{tr('config.mcpTrust')}</th>
          {columns.length ? columns.map(id => <th key={id}>{id}</th>) : <th>{tr('config.mcpServices')}</th>}
        </tr></thead>
        <tbody>{visible.map(p => {
          const row = snapshot(p)
          const state = row?.trust?.state
          const hint = state === 'required' ? 'config.mcpTrustInfo' : 'config.mcpTrustUnknown'
          const fallback = !row ? 'config.notChecked' : row.failed ? 'config.mcpListFailed'
            : columns.length ? 'config.mcpNotConfigured' : 'config.mcpNone'
          return <tr key={p.id} aria-busy={checking.has(p.id)}>
            <th scope="row">
              <div className="mcp-project-row">
                <button className="mcp-project" title={p.directory} disabled={busy} onClick={() => open(p.id)}>
                  {p.name}{p.archivedAt && ' · ' + tr('common.archived')}
                </button>
                <button className="icon-button" aria-label={tr('config.mcpRow', { name: p.name })} title={tr('config.mcpRowRefresh')} disabled={busy}
                  onClick={() => void refresh([p])}><RefreshCw size={14} className={checking.has(p.id) ? 'run-status-spinner' : ''} /></button>
              </div>
              <span className="mcp-checked" title={row ? timestamp.format(row.checkedAt) : undefined}>{row ? shortTimestamp.format(row.checkedAt) : '—'}</span>
            </th>
            <td title={row?.trust && tr('config.mcpTrustTime', { time: timestamp.format(row.trust.checkedAt) })}>
              {!state ? tr('config.notChecked') : state === 'trusted' ? <span data-status="ready">{tr('config.mcpTrusted')}</span>
                : <button className="mcp-link" data-status={state} disabled={busy} onClick={() => setNotice(tr(hint, { directory: p.directory }))}>
                  {tr(state === 'required' ? 'config.mcpNeedsTrust' : 'config.mcpUnknown')}</button>}
            </td>
            {!row || row.failed || !columns.length ? <td colSpan={columns.length || 1} data-status={row?.failed ? 'error' : undefined}>
              {tr(fallback)}</td> : columns.map(id => {
              const status = row.servers.find(item => item.id === id)?.status
              const login = status === 'requires_authentication' && cursorMcpIdentifier.test(id)
              return <td key={id} className={!status ? 'mcp-empty-cell' : undefined} title={!status ? tr('config.mcpNotConfigured') : undefined}
                aria-label={!status ? tr('config.mcpNotConfigured') : undefined}>{!status ? '—' : status === 'ready' ? <span data-status="ready">{tr(labels[status])}</span>
                : <button className="mcp-link" data-status={status} disabled={busy} aria-label={login ? tr('config.mcpRowLogin', { name: p.name, server: id }) : undefined}
                  onClick={() => login ? void refresh([p], id) : open(p.id)}>{tr(labels[status])}</button>}</td>
            })}
          </tr>
        })}</tbody>
      </table>
      {!busy && !visible.length && <p className="muted">{tr('config.mcpNoProjects')}</p>}
    </div>
  </div>
}
