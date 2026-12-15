import { useState } from 'react'
import { Archive, ArchiveRestore, ArrowLeft } from 'lucide-react'
import type { RunRecord } from '../../shared/contracts.ts'
import { ErrorLine, message } from '../components/ui.tsx'
import { useRun } from './useRun.ts'
import { RunDetail } from './RunDetail.tsx'
import type { RunViewProps } from './RunDetail.tsx'

function ArchivedRunView({ archived, setArchived, accept }: {
  archived: RunRecord; setArchived: (id: string, archived: boolean) => Promise<RunRecord>; accept: (record: RunRecord) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function restore() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await setArchived(archived.id, false)
      if (updated.id === archived.id) accept(updated)
    } catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }
  return <div className="run-detail">
    <div className="run-heading"><div className="run-title-row"><h1>{archived.title}</h1>
      <span className="run-scope"><span>{archived.project.name}</span>{archived.iteration && <><span className="run-scope-sep">/</span><span>{archived.iteration.name}</span></>}</span>
      <span className="chip"><Archive size={13} />单独归档</span></div>
      <button className="button compact primary" disabled={busy} onClick={() => void restore()}><ArchiveRestore size={15} />恢复任务</button>
    </div>
    <p className="caption">恢复任务后可以查看详情或继续操作。</p>
    <ErrorLine text={error} />
  </div>
}

export function RunView(props: RunViewProps) {
  const { run, archived, turnRevision, connected, error, accept } = useRun(props.id)
  if (archived) return <ArchivedRunView archived={archived} setArchived={props.setArchived} accept={accept} />
  if (!run) return <><button className="back-button" onClick={() => props.back()}><ArrowLeft size={16} />项目</button>{error ? <ErrorLine text={error} /> : <div className="loading">正在读取任务…</div>}</>
  return <RunDetail {...props} run={run} turnRevision={turnRevision} connected={connected} accept={accept} />
}
