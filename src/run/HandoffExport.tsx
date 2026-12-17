import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { downloadText } from './download-text.ts'
import { Download } from 'lucide-react'
import type { HandoffExport } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Check, Dialog, ErrorLine, Field, message } from '../components/ui.tsx'
import { CopyButton } from '../components/CopyButton.tsx'

export function HandoffExportButton({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Download size={15} />{tr('run.exportHandoff')}</button>
    {open && <HandoffExportDialog runId={runId} close={() => setOpen(false)} />}
  </>
}

function HandoffExportDialog({ runId, close }: { runId: string; close: () => void }) {
  const [data, setData] = useState<HandoffExport>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [includeSensitive, setIncludeSensitive] = useState(false)
  const [next, setNext] = useState('')

  useEffect(() => {
    let active = true
    void request<HandoffExport>(`/runs/${encodeURIComponent(runId)}/handoff?includeSensitive=${includeSensitive}`)
      .then(result => { if (active) setData(result) })
      .catch(error => { if (active) { setData(undefined); setError(message(error)) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [runId, includeSensitive])

  const markdown = data ? [data.heading, next.trim() && `## 下一步\n\n${next.trim()}`, data.body].filter(Boolean).join('\n\n') + '\n' : ''
  const ready = !loading && !!data

  function download() {
    if (!data) return
    downloadText(data.filename, markdown)
  }

  return <Dialog wide title={tr('run.exportHandoff')} note={tr('run.giveTheHandoffToTheNext')} onClose={close}>
    <div className="dialog-body">
      <Field label={tr('run.nextStepOptional')}><textarea rows={2} value={next} onChange={event => setNext(event.target.value)} /></Field>
      {!!(data?.sensitiveCount || data?.privateExecution) && <Check checked={includeSensitive} onChange={checked => {
        if (loading) return
        setLoading(true)
        setError('')
        setIncludeSensitive(checked)
      }}>{tr('run.includes')}{[data.sensitiveCount && tr('run.sensitiveCount', { count: data.sensitiveCount }), data.privateExecution && tr('run.lessonDisclosure')].filter(Boolean).join(tr('run.and'))}</Check>}
      {loading ? <p className="caption" role="status">{tr('run.preparingHandoff')}</p> : data && <>
        <p className="caption">{tr('run.indexed')} {data.elementCount} {tr('run.indexedResourceHint')}</p>
        <Field label={tr('run.markdownPreview')}><textarea className="mono" rows={12} readOnly value={markdown} /></Field>
      </>}
      <ErrorLine text={error} />
    </div>
    <div className="dialog-footer">
      <CopyButton label={tr('run.copyMarkdown')} text={markdown} disabled={!ready} onStart={() => setError('')}
        onError={() => setError(tr('run.handoffClipboardFailure'))} />
      <button type="button" className="button primary" disabled={!ready} onClick={download}><Download size={15} />{tr('plans.downloadMarkdown')}</button>
    </div>
  </Dialog>
}
