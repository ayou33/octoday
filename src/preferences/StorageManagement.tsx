import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { storageCleanupKinds } from '../../shared/storage-management.ts'
import type { ProjectStorageReport, StorageBackupResult, StorageCleanupKind, StorageCleanupResult, StorageCompactResult, StorageUsage } from '../../shared/storage-management.ts'
import { read, request } from '../api.ts'
import { Check, ErrorLine, message } from '../components/ui.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'

const cleanupOptions = {
  'native-events': { get label() { return tr('preferences.rawDebugLogs') }, get detail() { return tr('preferences.removeDebugEntriesFromRawEvents') } },
  'file-previews': { get label() { return tr('preferences.diffPreviews') }, get detail() { return tr('preferences.diffCleanupHint') } },
} satisfies Record<StorageCleanupKind, { label: string; detail: string }>

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

function BackupActions({ dataDirectory, disabled }: { dataDirectory: string; disabled: boolean }) {
  const [picker, setPicker] = useState<'backup' | 'source' | 'restore-copy'>()
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState<'backup' | 'restore-copy'>()
  const [result, setResult] = useState<{ action: 'backup' | 'restore-copy'; value: StorageBackupResult }>()
  const [error, setError] = useState('')

  async function choose(directory: string) {
    setPicker(undefined)
    if (picker === 'source') {
      setSource(directory)
      setPicker('restore-copy')
      return
    }
    if (!picker) return
    setBusy(picker)
    setError('')
    setResult(undefined)
    try {
      const value = await request<StorageBackupResult>(`/storage/${picker}`, 'POST', {
        dataDirectory, destination: directory, ...(picker === 'restore-copy' && { source }),
      })
      setResult({ action: picker, value })
    } catch (error) { setError(message(error)) }
    finally { setBusy(undefined) }
  }

  return <div className="preference-fields">
    <strong>{tr('preferences.backupAndRestore')}</strong>
    <p className="caption">{tr('preferences.backupDescription')}</p>
    <div className="preference-actions">
      <button type="button" className="button" disabled={disabled || !!busy} onClick={() => setPicker('backup')}>{tr('preferences.createBackup')}</button>
      <button type="button" className="button" disabled={disabled || !!busy} onClick={() => setPicker('source')}>{tr('preferences.prepareRestoredCopy')}</button>
    </div>
    {busy && <p className="caption" role="status">{busy === 'backup' ? tr('preferences.creatingAndVerifyingBackup') : tr('preferences.checkingBackupAndPreparingACopy')}</p>}
    <ErrorLine text={error} />
    {result && <div role="status">
      <strong>{result.action === 'backup' ? tr('preferences.backupCreatedAndVerified') : tr('preferences.restoredCopyVerified')}</strong>
      <p className="mono path">{result.value.directory}</p>
      <p className="caption">{result.value.counts.projects} {tr('preferences.projects')} {result.value.counts.runs} {tr('preferences.tasks')} {result.value.counts.templates} {tr('preferences.pipelines')} {result.value.counts.credentials} {tr('preferences.credentials')}</p>
      {result.action === 'restore-copy' && <p className="caption">{tr('preferences.toStartWithThisCopySet')} <code>{result.value.preferencesFile}</code>。</p>}
    </div>}
    {picker && <DirectoryPicker key={picker} initial={dataDirectory}
      title={picker === 'source' ? tr('preferences.chooseBackupToRestore') : picker === 'backup' ? tr('preferences.chooseBackupDestination') : tr('preferences.chooseRestoreDestination')}
      close={() => setPicker(undefined)} select={directory => void choose(directory)} />}
  </div>
}

export function StorageManagement({ disabled, taskRunning }: { disabled: boolean; taskRunning: boolean }) {
  const [usage, setUsage] = useState<StorageUsage>()
  const [selected, setSelected] = useState<StorageCleanupKind[]>([])
  const [busy, setBusy] = useState<'clean' | 'compact'>()
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const kinds = selected.filter(kind => usage?.cleanup[kind].records)
  const unavailable = disabled || loading || !!busy

  useEffect(() => {
    const controller = new AbortController()
    read<StorageUsage>('/storage', controller.signal)
      .then(value => { if (!controller.signal.aborted) setUsage(value) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  function reload() {
    setLoading(true)
    setError('')
    setResult('')
    setRevision(current => current + 1)
  }

  async function manage(action: 'clean' | 'compact') {
    if (unavailable || !usage) return
    if (action === 'clean' && (!kinds.length || !window.confirm(
      tr('preferences.confirmCleanup', { selection: kinds.map(kind => `「${cleanupOptions[kind].label}」`).join('、') })))) return
    if (action === 'compact' && taskRunning) return
    setBusy(action)
    setError('')
    setResult('')
    const target = { dataDirectory: usage.dataDirectory }
    try {
      if (action === 'clean') {
        const cleaned = await request<StorageCleanupResult>('/storage', 'POST', { ...target, action, kinds })
        setUsage(cleaned.usage)
        setSelected([])
        setResult(cleaned.deleted ? tr('preferences.selectedDataClearedFreePagesCan') : tr('preferences.selectedDataCleared'))
      } else {
        const compacted = await request<StorageCompactResult>('/storage', 'POST', { ...target, action })
        setUsage(compacted.usage)
        const freed = usage.databaseBytes + usage.walBytes - compacted.usage.databaseBytes - compacted.usage.walBytes
        setResult(compacted.checkpointPending ? tr('preferences.databaseCompactedTheWriteLogIs')
          : freed > 0 ? tr('preferences.reclaimed', { size: formatBytes(freed) }) : tr('preferences.compactNoSavings'))
      }
    } catch (error) { setError(message(error)) }
    finally { setBusy(undefined) }
  }

  return <section className="panel" aria-labelledby="storage-management-title">
    <div className="panel-header"><div><h2 id="storage-management-title">{tr('preferences.storageManagement')}</h2>
      <p>{tr('preferences.storageDescription')}</p></div></div>
    <div className="preference-fields">
      {usage && <>
        <dl className="storage-usage">
          <div><dt>{tr('preferences.database')}</dt><dd>{formatBytes(usage.databaseBytes)}</dd></div>
          <div><dt>{tr('preferences.writeAheadLogWal')}</dt><dd>{formatBytes(usage.walBytes)}</dd></div>
          <div><dt>{tr('preferences.reusableSpace')}</dt><dd>{formatBytes(usage.reusableBytes)}</dd></div>
        </dl>
        <ProjectUsage key={revision + ':' + result} directory={usage.dataDirectory} disabled={unavailable} />
        <fieldset className="storage-cleanup-options" aria-label={tr('preferences.removableData')} disabled={unavailable}>
          {storageCleanupKinds.map(kind => {
            const { label, detail } = cleanupOptions[kind]
            return <Check key={kind} disabled={!usage.cleanup[kind].records}
              checked={kinds.includes(kind)} detail={detail} onChange={checked =>
                setSelected(current => checked ? [...current, kind] : current.filter(item => item !== kind))}>
              {label} · {formatBytes(usage.cleanup[kind].bytes)}
            </Check>
          })}
        </fieldset>
        {kinds.length > 0 && <p role="status">{tr('preferences.selectedData')} {formatBytes(kinds.reduce((sum, kind) => sum + usage.cleanup[kind].bytes, 0))}{tr('preferences.acrossAllProjects')}</p>}
        <p className="caption">{tr('preferences.cleanupRetentionHint')}</p>
        {taskRunning && <p className="caption">{tr('preferences.compactAfterTasks')}</p>}
      </>}
      <ErrorLine text={error} />
      <div className="preference-actions">
        {(result || loading || busy) && <span className="caption storage-status" role="status">
          {loading ? tr('preferences.loadingUsage') : busy === 'clean' ? tr('preferences.clearing') : busy === 'compact' ? tr('preferences.reclaimingSpace') : result}
        </span>}
        <button type="button" className="button" disabled={unavailable} onClick={reload}>{tr('preferences.refreshUsage')}</button>
        {usage && <>
          <button type="button" className="button" disabled={unavailable || taskRunning}
            onClick={() => void manage('compact')}>{tr('preferences.reclaimSpace')}</button>
          <button type="button" className="button danger" disabled={unavailable || !kinds.length}
            onClick={() => void manage('clean')}>{tr('preferences.clearSelected')}</button>
        </>}
      </div>
    </div>
    {usage && <BackupActions key={usage.dataDirectory} dataDirectory={usage.dataDirectory} disabled={unavailable} />}
  </section>
}

function ProjectUsage({ directory, disabled }: { directory: string; disabled: boolean }) {
  const [report, setReport] = useState<ProjectStorageReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function analyze() {
    setBusy(true)
    setError('')
    try {
      const data = await request<ProjectStorageReport>('/storage/projects')
      if (data.dataDirectory !== directory) throw new Error(tr('preferences.storageChanged'))
      setReport(data)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const projects = report?.dataDirectory === directory ? report.projects : undefined
  const columns = ['records', 'logs', 'images', 'previews', 'total'] as const
  return <div>
    <button type="button" className="button compact" disabled={busy || disabled} onClick={() => void analyze()}>
      {busy ? tr('experiences.calculating') : projects ? tr('preferences.reanalyzeProjects') : tr('preferences.analyzeProjects')}
    </button>
    <ErrorLine text={error} />
    {projects && (projects.length ? <>
      <p className="caption">{tr('preferences.usageEstimateHint')}</p>
      <div className="storage-projects"><table aria-label={tr('preferences.taskStorageByProject')}>
        <thead><tr><th>{tr('projects.project')}</th><th>{tr('tasks.history')}</th><th>{tr('preferences.executionLogs')}</th><th>{tr('preferences.images')}</th><th>{tr('preferences.diffSize')}</th><th>{tr('preferences.total')}</th></tr></thead>
        <tbody>{projects.map(row => <tr key={row.id}><th scope="row">{row.name} · {row.tasks} {tr('experiences.items')}</th>
          {columns.map(key => <td key={key}>{formatBytes(row[key])}</td>)}</tr>)}</tbody>
        <tfoot><tr><th scope="row">{tr('plans.allProjects')}</th>{columns.map(key => <td key={key}>{formatBytes(projects.reduce((sum, row) => sum + row[key], 0))}</td>)}</tr></tfoot>
      </table></div>
    </> : <p className="caption">{tr('preferences.noTaskData')}</p>)}
  </div>
}
