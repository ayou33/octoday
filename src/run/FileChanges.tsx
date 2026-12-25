import { tr } from '../i18n/index.ts'
import { parallelFileWarning } from '../../shared/task-review.ts'
import { File, FileDiff, ChevronRight } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { Attempt, FileChangePreview } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { Empty, ErrorLine } from '../components/ui.tsx'
import { fileBreakdown, fileCheckIssue } from './log/run-summary.ts'

export const fileChangeLabels = { get added() { return tr('run.added') }, get modified() { return tr('run.modified') }, get deleted() { return tr('tasks.delete') }, get unknown() { return tr('run.changed') } }
const labels = fileChangeLabels
export const knownKinds = ['added', 'modified', 'deleted'] as const

function FilePreview({ runId, stage, attempt, path, id }: {
  runId: string; stage: number; attempt: number; path: string; id: string
}) {
  const [preview, setPreview] = useState<FileChangePreview | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ stage: String(stage), attempt: String(attempt), path })
    read<FileChangePreview | null>(`/runs/${encodeURIComponent(runId)}/file-preview?${query}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setPreview(value) })
      .catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [runId, stage, attempt, path])

  return <div id={id} className="file-preview-body">
    {error ? <ErrorLine text={error} /> : preview === undefined ? <p role="status">{tr('run.loadingPreview')}</p>
      : preview === null ? <p>{tr('run.noTextPreviewSavedForThis')}</p>
        : preview.lines.length === 0 ? <p>{tr('run.noLinesOfText')}</p> : <>
          {preview.comparisonLimited && <p className="caption">{tr('run.diffContextWarning')}</p>}
          {preview.truncated && <p className="caption">{tr('run.previewTruncated')}</p>}
          <div className="file-preview-diff" role="region" aria-label={tr('run.textDiff')} tabIndex={0}>
            {preview.lines.map(({ kind, text, before, after }, index) => <div className={`file-preview-line ${kind}`} key={index}>
              <span className="file-preview-number" aria-label={before === undefined ? undefined : tr('run.oldLine', { number: before })}>{before}</span>
              <span className="file-preview-number" aria-label={after === undefined ? undefined : tr('run.newLine', { number: after })}>{after}</span>
              <span aria-label={kind === 'added' ? tr('run.added') : kind === 'deleted' ? tr('tasks.delete') : undefined}>{kind === 'added' ? '+' : kind === 'deleted' ? '−' : ''}</span>
              <code>{text}</code>
            </div>)}
          </div>
        </>}
  </div>
}

export function FileChanges({ attempt, runId, stage, initialPath }: { attempt: Attempt; runId: string; stage: number; initialPath?: string }) {
  const [previewPath, setPreviewPath] = useState(initialPath)
  const previewId = useId()
  const changes = attempt.fileChanges
  const warning = parallelFileWarning(attempt)
  const legacy = attempt.acceptance?.files?.map(path => ({ path, kind: 'unknown' as const }))
  const files = changes?.files ?? legacy ?? []
  if (!files.length) {
    if (changes?.coverage === 'workspace' || changes?.coverage === 'api') {
      return <Empty icon={FileDiff} title={tr('run.noChangesYet')}>{warning}</Empty>
    }
    if (changes?.coverage === 'unavailable') {
      return <Empty icon={FileDiff} title={tr('run.workspaceVerificationFailed')}>{fileCheckIssue(changes.issue) ?? tr('run.someFilesMayBeOutsideThe')}</Empty>
    }
    return <Empty icon={FileDiff} title={attempt.status === 'running' ? tr('run.changesAreRecordedAtCompletion') : tr('run.noChangesRecordedForThisAttempt')} />
  }
  const total = changes?.total ?? files.length
  const counts = changes && total === files.length ? fileBreakdown(files) : undefined
  return <section className="run-file-changes" aria-label={tr('run.changesThisAttempt')}>
    {warning && <p className="task-execution-warning">{warning}</p>}
    <header className="file-change-summary">
      <div className="file-change-heading">
        <h3><FileDiff size={17} aria-hidden="true" />{total} {tr('run.filesChanged')}</h3>
        {changes?.coverage === 'api' && <span className="caption">{tr('run.filesWrittenByApiToolsChecked')}</span>}
        {total > files.length && <span className="caption">{tr('run.showingFirst')} {files.length} {tr('run.items')}</span>}
      </div>
      {counts && <div className="file-change-counts">
        {knownKinds.filter(kind => counts[kind] > 0).map(kind =>
          <span className={`status file-change-kind ${kind}`} key={kind}>{labels[kind]} {counts[kind]}</span>)}
      </div>}
    </header>
    <ul role="list">{files.map(({ path, kind }) => {
      const nameStart = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
      const expanded = previewPath === path
      return <li key={path}>
        <button type="button" className="file-change-row" aria-expanded={expanded} aria-controls={expanded ? previewId : undefined}
          onClick={() => setPreviewPath(expanded ? undefined : path)}>
          <File size={15} className="file-change-icon" aria-hidden="true" />
          <code className="file-change-path">
            {nameStart > 0 && <><span className="file-change-directory">{path.slice(0, nameStart)}</span><wbr /></>}
            <span className="file-change-name">{path.slice(nameStart)}</span>
          </code>
          <span className={`status file-change-kind ${kind}`}>{labels[kind]}</span>
          <ChevronRight size={15} className="file-change-icon file-change-chevron" aria-hidden="true" />
        </button>
        {expanded && <FilePreview runId={runId} stage={stage} attempt={attempt.number} path={path} id={previewId} />}
      </li>
    })}</ul>
  </section>
}
