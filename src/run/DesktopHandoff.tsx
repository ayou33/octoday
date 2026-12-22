import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import { engineCapabilities } from '../../shared/engines.ts'
import type { Attempt, Run } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Dialog, ErrorLine, Field, message } from '../components/ui.tsx'
import { CopyButton } from '../components/CopyButton.tsx'

export function DesktopHandoff({ run, stageIndex, attempt }: { run: Run; stageIndex: number; attempt?: Attempt }) {
  const [error, setError] = useState('')
  const [manualCopy, setManualCopy] = useState('')
  const stage = run.stages[stageIndex]
  const thread = stage.engine && !isApiExecutor(stage.engine) && engineCapabilities(stage.engine.provider).desktopHandoff && terminalStatuses.has(run.status)
    ? attempt?.sessionId : undefined
  const url = thread && /^[a-z0-9_-]{1,128}$/i.test(thread) && thread !== 'new' && /Windows|Macintosh/.test(navigator.userAgent)
    ? `codex://threads/${thread}` : undefined

  async function contextText() {
    const { text } = await request<{ text: string }>(`/runs/${encodeURIComponent(run.id)}/desktop-prompt?stage=${stageIndex}`)
    return text
  }

  return <>
    {url && <a className="button" href={url}><ArrowUpRight size={15} aria-hidden="true" />{tr('run.openInCodexDesktop')}</a>}
    <CopyButton label={tr('run.copyContext')} text={contextText} pendingLabel={tr('run.preparing')} onStart={() => setError('')}
      onError={(failure, text) => { if (text === undefined) setError(message(failure)); else setManualCopy(text) }} />
    <ErrorLine text={error} />
    {manualCopy && <Dialog title={tr('run.taskAndContext')} note={tr('run.selectTextToCopyToThe')} onClose={() => setManualCopy('')}>
      <div className="dialog-body"><Field label={tr('run.handoffText')}><textarea autoFocus rows={14} readOnly value={manualCopy} onFocus={event => event.currentTarget.select()} /></Field></div>
    </Dialog>}
  </>
}
