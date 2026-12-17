import { tr } from '../i18n/index.ts'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { ArrowUp, Check, ChevronRight, Download, File, Folder, HardDrive, Monitor } from 'lucide-react'
import type { DirectoryBrowser, DirectoryEntry } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Check as Checkbox, Dialog, ErrorLine, message } from './ui.tsx'

const dropTypes = ['Files', 'text/plain', 'text/uri-list', 'application/x-moz-file']

function localPath(value: string) {
  const path = value.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (/^file:/i.test(path)) {
    try {
      const url = new URL(path)
      const name = decodeURIComponent(url.pathname)
      if (url.host) return '//' + url.host + name
      return /^\/[a-z]:\//i.test(name) ? name.slice(1) : name
    } catch { return undefined }
  }
  if (!/[\r\n\0]/.test(path) && /^(\/|\\\\|[a-z]:[\\/])/i.test(path)) return path
}

export function DirectoryPicker({ initial, close, select, title = tr('components.chooseProjectDirectory'), fileMode = false, allowFolder = false, projectDirectory }: {
  initial: string; close: () => void; select: (path: string) => void; title?: string; fileMode?: boolean; allowFolder?: boolean; projectDirectory?: string
}) {
  const [view, setView] = useState<DirectoryBrowser>()
  const [address, setAddress] = useState(initial)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [selectedFile, setSelectedFile] = useState('')
  const [filter, setFilter] = useState('')
  const [showHidden, setShowHidden] = useState(true)
  const [dragOver, setDragOver] = useState(false)
  const [dropCandidates, setDropCandidates] = useState<DirectoryEntry[]>([])
  const requestId = useRef(0)
  const dropHintId = useId()

  const browse = useCallback(async (path?: string) => {
    const id = ++requestId.current
    setBusy(true)
    setError('')
    setDropCandidates([])
    try {
      const query = new URLSearchParams()
      if (path) query.set('path', path)
      if (fileMode) query.set('files', '1')
      const result = await request<DirectoryBrowser>(`/directories?${query}`)
      if (requestId.current !== id) return
      setView(result)
      setFilter('')
      setAddress(result.kind === 'directory' ? result.path : '')
      setSelectedFile(result.kind === 'directory' ? result.selectedFile ?? '' : '')
    } catch (error) {
      if (requestId.current === id) setError(message(error))
    } finally {
      if (requestId.current === id) setBusy(false)
    }
  }, [fileMode])

  useEffect(() => {
    void browse(initial || undefined)
    return () => { requestId.current++ }
  }, [initial, browse])

  const directory = view?.kind === 'directory' ? view : undefined
  const locations = view?.kind === 'locations'
  const selected = fileMode ? selectedFile : directory?.path
  const needle = filter.trim().toLowerCase()
  const entries = view?.entries.filter(({ name, path }) => (showHidden || !name.startsWith('.'))
    && (name.toLowerCase().includes(needle) || (locations && path.toLowerCase().includes(needle))))
  const downloads = view?.shortcuts?.downloads
  const desktop = view?.shortcuts?.desktop
  const awaitingDropChoice = dropCandidates.length > 0

  async function locateDroppedPath(name: string, size?: number) {
    const id = ++requestId.current
    setBusy(true)
    setError('')
    setSelectedFile('')
    try {
      const matches = await request<DirectoryEntry[]>('/directories/dropped-path', 'POST', {
        name, size, currentDirectory: directory?.path, projectRoot: projectDirectory,
      })
      if (requestId.current !== id) return
      setDropCandidates(matches)
      if (!matches.length) setError(tr('components.missingDrop', { name: name }))
    } catch {
      if (requestId.current === id) setError(tr('components.dropPathUnavailable'))
    } finally {
      if (requestId.current === id) setBusy(false)
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragOver(false)
    setDropCandidates([])
    const transfer = event.dataTransfer
    const uris = transfer.getData('text/uri-list').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    if (transfer.files.length > 1 || uris.length > 1) {
      setError(tr('components.dropOneFileOrPathAt'))
      return
    }
    const path = localPath(uris[0] ?? '') ?? localPath(transfer.getData('application/x-moz-file')) ?? localPath(transfer.getData('text/plain'))
    if (path) {
      void browse(path)
      return
    }
    const item = Array.from(transfer.items).find(item => item.kind === 'file')?.webkitGetAsEntry?.()
    const file = transfer.files[0]
    if (item?.isDirectory) void locateDroppedPath(item.name)
    else if (file && fileMode) void locateDroppedPath(file.name, file.size)
    else setError(file ? tr('components.selectAFolderOrDropIts') : tr('components.dropTheFullPathOfA'))
  }

  return <Dialog title={title} onClose={close} wide>
    <div className="dialog-body">
      <div className="action-row directory-nav">
        {projectDirectory && <button type="button" className="button" onClick={() => { void browse(projectDirectory) }}><Folder size={16} />{tr('components.projectDirectory')}</button>}
        <button type="button" className="button" disabled={locations && !busy} onClick={() => { void browse() }}><HardDrive size={16} />{tr('components.locations')}</button>
        <button type="button" className="button" disabled={!downloads} onClick={() => { if (downloads) void browse(downloads) }}><Download size={16} />{tr('components.downloads')}</button>
        <button type="button" className="button" disabled={!desktop} onClick={() => { if (desktop) void browse(desktop) }}><Monitor size={16} />{tr('components.desktop')}</button>
        {directory?.parent && <button type="button" className="button" disabled={busy} onClick={() => { void browse(directory.parent!) }}><ArrowUp size={16} />{tr('components.upOneLevel')}</button>}
        <Checkbox checked={showHidden} onChange={setShowHidden}>{tr('components.showHiddenItems')}</Checkbox>
        <input className="directory-filter" type="search" aria-label={tr('components.filterList')}
          placeholder={tr('components.filterByName')} value={filter} onChange={event => setFilter(event.target.value)} />
      </div>
      <form className="directory-address" onSubmit={event => { event.preventDefault(); if (address.trim()) void browse(address.trim()) }}>
        <input className="mono" aria-label={fileMode ? tr('components.fileOrDirectoryPath') : tr('components.directoryPath')} placeholder={tr('components.enterAnAbsolutePath')} value={address} disabled={busy} onChange={event => setAddress(event.target.value)} />
        <button className="button" disabled={busy || !address.trim()}>{tr('components.go')}</button>
      </form>
      <ErrorLine text={error} />
      {awaitingDropChoice && <div className="directory-entries directory-drop-candidates">
        <p className="caption" role="status">{tr('components.chooseThePathOfTheDropped')}</p>
        {dropCandidates.map(entry => <button key={entry.path} type="button" className="directory-entry" onClick={() => void browse(entry.path)}>
          {entry.kind === 'file' ? <File size={17} /> : <Folder size={17} />}
          <span className="mono">{entry.path}</span><ChevronRight size={15} />
        </button>)}
      </div>}
      <div className={dragOver ? 'directory-entries is-drag-over' : 'directory-entries'} aria-busy={busy} aria-describedby={dropHintId}
        onDragOver={event => {
          if (event.dataTransfer.types.some(type => dropTypes.includes(type))) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            setDragOver(true)
          }
        }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragOver(false)
        }}
        onDrop={drop}>
        {busy ? <p className="caption">{tr('components.loadingDirectory')}</p> : entries?.length ? entries.map(entry =>
          <button type="button" className={`directory-entry${entry.path === selectedFile ? ' selected' : ''}`} key={entry.path}
            aria-pressed={entry.kind === 'file' ? entry.path === selectedFile : undefined}
            draggable onDragStart={event => {
              event.dataTransfer.setData('text/plain', entry.path)
              event.dataTransfer.effectAllowed = 'copy'
            }}
            onClick={() => { if (entry.kind === 'file') setSelectedFile(entry.path); else void browse(entry.path) }}>
            {entry.kind === 'file' ? <File size={17} /> : locations ? <HardDrive size={17} /> : <Folder size={17} />}
            <span>{entry.name}{locations && entry.name !== entry.path && <small className="mono">{entry.path}</small>}</span>
            {entry.path === selectedFile ? <Check size={15} /> : entry.kind === 'directory' ? <ChevronRight size={15} /> : null}
          </button>) : view && <p className="caption">{view.entries.length
          ? needle ? tr('components.noMatches') : tr('components.itemsInThisListAreHidden')
          : fileMode ? tr('components.noFilesOrFoldersAvailable') : tr('components.noDirectoriesAvailable')}</p>}
      </div>
      <p className="caption" id={dropHintId}>{tr('components.dropAFileOrFullPath')}</p>
    </div>
    <div className="dialog-footer"><button type="button" className="button" onClick={close}>{tr('common.cancel')}</button>
      {fileMode && allowFolder && directory && <button type="button" className="button" disabled={busy || awaitingDropChoice} onClick={() => select(directory.path)}>{tr('components.useThisFolder')}</button>}
      <button type="button" className="button primary" disabled={busy || awaitingDropChoice || !selected} onClick={() => { if (selected) select(selected) }}>{fileMode ? tr('components.useThisFile') : tr('components.useThisDirectory')}</button></div>
  </Dialog>
}
