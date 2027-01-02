import { Select } from '../components/Select.tsx'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Project } from '../../shared/contracts.ts'
import type { McpSnapshot } from '../../shared/engine-mcp.ts'
import { request } from '../api.ts'
import { currentLocale, tr } from '../i18n/index.ts'
import { message } from '../components/ui.tsx'
import { acpMismatch, claudeTrustLabel, claudeResult, checkInPairs, hasMcpIssue, labels, configLabel, inventoryLabel, loginMessage, serviceDetails } from './engine-mcp-overview.ts'

type Snapshot = McpSnapshot
type Props = {
  path: string; projects: Project[]; open: (id: string) => void
}

export function EngineMcpOverview({ path, projects, open }: Props) {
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
  const snapshot = (p: Project) => rows.get(p.id)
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
    return () => { active.current?.abort(); active.current = undefined }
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
          const current = snapshot(project)
          // Authorize the directory the server actually checked (realpath), not the registered path.
          const login = server ? { server, directory: current?.directory ?? project.directory, scope: current?.scope } : undefined
          const row = await request<Snapshot>(path, 'POST', { projectId, login, checkTrust: !server }, signal)
          if (signal.aborted) return
          results.set(projectId, row)
          if (server) {
            if (row.inventory && !row.loginIssue && row.servers.some(item => item.id === server && item.auth === 'signed_in')) {
              const updated = await request<Snapshot[]>(path, 'GET', undefined, signal)
              if (signal.aborted) return
              for (const item of updated) results.set(item.projectId, item)
            }
            const ready = row.servers.some(s => s.id === server && s.status === 'ready')
            setNotice(row.loginIssue ? loginMessage(row.loginIssue) : tr(ready ? 'config.mcpSuccess' : 'config.mcpIncomplete', { server }))
          }
        } catch (error) {
          if (signal.aborted) return
          setNotice(message(error))
          if (!server) results.set(projectId, {
            directory: project.directory, projectId, trust: snapshot(project)?.trust, servers: [], failed: true, checkedAt: Date.now(),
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

  return <div className="dialog-body engine-mcp mcp-overview">
    <div className="mcp-filters">
      <Select aria-label={tr('config.mcpService')} value={selected} disabled={busy} onChange={e => setService(e.target.value)}>
        <option value="">{tr('config.mcpAll')}</option>
        {services.map(id => <option key={id} value={id}>{id}</option>)}
      </Select>
      <label className="checkbox"><input type="checkbox" checked={issues} disabled={busy}
        onChange={e => setIssues(e.target.checked)} />{tr('config.mcpIssues')}</label>
      <label className="checkbox"><input type="checkbox" checked={archived} disabled={busy}
        onChange={e => { setArchived(e.target.checked); setService('') }} />{tr('config.mcpArchived')}</label>
      {progress ? <button className="button compact mcp-batch-action" onClick={() => active.current?.abort()}>{tr('common.cancel')}</button>
        : <button className="button compact mcp-batch-action" disabled={busy || !visible.length} onClick={() => void refresh(visible)}>
          <RefreshCw size={15} aria-hidden="true" />{tr('config.mcpBatch')}</button>}
    </div>
    <div role="status" className="mcp-notice mcp-overview-notice"
      data-progress={!!progress || undefined}
      style={progress ? { '--mcp-progress': `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` } as CSSProperties : undefined}>
      {progress ? tr('config.mcpProgress', {
        done: progress.done.toLocaleString(locale), total: progress.total.toLocaleString(locale),
      }) : notice || tr(busy ? 'config.mcpChecking' : 'config.mcpCached')}
    </div>
    <div className="mcp-matrix">
      <table className="table-compact" aria-label={tr('config.mcpOverview')}>
        <thead><tr>
          <th>{tr('projects.project')}</th><th>{tr('config.mcpTrust')}</th>
          {columns.length ? columns.map(id => <th key={id}>{id}</th>) : <th>{tr('config.mcpServices')}</th>}
        </tr></thead>
        <tbody>{visible.map(p => {
          const row = snapshot(p)
          const state = row?.trust?.state
          const hint = state === 'required' ? 'config.mcpTrustInfo' : 'config.mcpTrustUnknown'
          const evidence = row?.claude ? claudeTrustLabel(row.trust) : row?.trust?.projectConfig ? configLabel(row.trust) + ' · ' + tr('config.codexTrustHelp')
            : state === 'trusted' ? tr('config.mcpSessionEvidence')
            : row?.trust?.error === 'missing' ? tr('config.cliMissing')
            : row?.trust?.error === 'login' ? tr('config.signInRequired') : tr(hint, { directory: p.directory })
          const fallback = !row ? 'config.notChecked' : row.failed ? row.error === 'missing' ? 'config.cliMissing' : 'config.mcpListFailed'
            : row.incomplete ? 'config.mcpPartial'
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
            <td title={row?.trust && tr('config.mcpTrustTime', { time: timestamp.format(row.trust.checkedAt) }) + ' · ' + evidence}>
              {row?.trust?.approvalPending && <div className="caption">{tr('config.claudePending')}</div>}
              {row?.trust?.projectConfig && <div className="caption">{configLabel(row.trust)}</div>}
              {!state ? tr('config.notChecked') : state === 'trusted' ? <span data-status="ready">{tr('config.mcpTrusted')}</span>
                : <button className="mcp-link" data-status={state} disabled={busy} onClick={() => setNotice(evidence)}>
                  {tr(state === 'required' ? 'config.mcpNeedsTrust' : 'config.mcpUnknown')}</button>}
            </td>
            {!row || row.failed || !columns.length ? <td colSpan={columns.length || 1} data-status={row?.failed ? 'error' : undefined}>
              {row?.claude && row.incomplete ? claudeResult(row.claude) : row?.inventory && row.incomplete ? inventoryLabel(row) : tr(fallback)}</td> : columns.map(id => {
              const item = row.servers.find(item => item.id === id)
              const status = item?.status
              const missing = tr(row.incomplete ? 'config.mcpUnknown' : 'config.mcpNotConfigured')
              const login = status === 'requires_authentication' && item?.authorization === 'automatic'
              return <td key={id} className={!status ? 'mcp-empty-cell' : undefined} title={!status ? missing : item && serviceDetails(item, locale)}
                aria-label={!status ? missing : undefined}>{!status ? row.incomplete ? '?' : '—' : item && acpMismatch(item) ? <button className="mcp-link" data-status="error" disabled={busy} onClick={() => setNotice(id + ' · CLI · ' + (item.acpOnly ? tr('config.claudeAbsent') : tr(labels[item.status])) +
                    ' · ACP · ' + (item.acpStatus && item.acpStatus !== 'absent' ? tr(labels[item.acpStatus]) : tr('config.claudeAbsent')))}>{tr('config.claudeMismatch')}</button> : item?.recheck ? tr('config.mcpRecheck') : status === 'ready' ? <span data-status="ready">{tr(labels[status])}</span>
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
