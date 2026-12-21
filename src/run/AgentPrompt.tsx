import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { Pencil, Sparkles } from 'lucide-react'
import type { AgentPromptPreview, Run } from '../../shared/contracts.ts'
import { editablePrompt } from '../../shared/read-only.ts'
import { maxOptimizationInput } from '../../shared/prompt-optimizer.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, ErrorLine, Field, FoldChevron, message } from '../components/ui.tsx'
import { PromptContext } from './PromptContext.tsx'

export function AgentPrompt({ run, stageIndex, optimizer, onSaved, contextVersion }: {
  run: Run; stageIndex: number; optimizer?: PromptOptimizerSettings; onSaved: (run: Run) => void; contextVersion?: string
}) {
  const revision = run.revision ?? 0
  const base = `/runs/${encodeURIComponent(run.id)}`
  const path = `${base}/prompt?stage=${stageIndex}`
  const [preview, setPreview] = useState<AgentPromptPreview>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [resetting, setResetting] = useState(false)

  useEffect(() => {
    let active = true
    void request<AgentPromptPreview>(path).then(result => {
      if (active) { setPreview(result); setError('') }
    }).catch(error => { if (active) { setPreview(undefined); setError(message(error)) } })
    return () => { active = false }
  }, [path, contextVersion])

  async function restoreAutomatic() {
    setResetting(true)
    setError('')
    try { onSaved(await request<Run>(path, 'PUT', { text: null, revision })) }
    catch (error) { setError(message(error)) }
    finally { setResetting(false) }
  }

  return <>
    <ErrorLine text={error} />
    {preview ? <>
      {preview.edited && <div className="action-row">
        <button type="button" className="button compact" disabled={resetting} onClick={() => void restoreAutomatic()}>{tr('run.restoreAutomaticPrompt')}</button>
      </div>}
      <details className="event-item agent-prompt-preview" open>
        <summary>
          <span>{preview.edited ? tr('run.customAgentPrompt') : tr('run.previewAgentPrompt')}</span>
          <button type="button" className="icon-button" aria-label={tr('preferences.editPrompt')} title={tr('preferences.editPrompt')} disabled={resetting} onClick={event => {
            event.preventDefault()
            setEditing(true)
          }}><Pencil size={15} aria-hidden="true" /></button>
          <FoldChevron />
        </summary>
        <pre>{preview.text}</pre>
      </details>
      {preview.context ? <PromptContext runId={run.id} stage={stageIndex} preview={preview.context} />
        : <p className="caption">{tr('run.previewHint')}</p>}
      {editing && <PromptEditor initial={editablePrompt(run, preview.text)} optimizer={optimizer}
        optimizePath={`${base}/optimize-prompt?stage=${stageIndex}`} close={() => setEditing(false)}
        save={async text => {
          const updated = await request<Run>(path, 'PUT', { text, revision })
          onSaved(updated)
          setEditing(false)
        }} />}
    </> : !error && <p className="caption">{tr('run.generatingPreview')}</p>}
  </>
}

function PromptEditor({ initial, optimizePath, optimizer, close, save }: {
  initial: string; optimizePath: string; optimizer?: PromptOptimizerSettings; close: () => void; save: (text: string) => Promise<void>
}) {
  const [text, setText] = useState(initial)
  const [suggestion, setSuggestion] = useState<string>()
  const [optimizing, setOptimizing] = useState(false)
  const [error, setError] = useState('')
  const tooLong = text.trim().length > maxOptimizationInput

  async function optimize() {
    if (!optimizer?.enabled || optimizing || tooLong || !text.trim()) return
    setOptimizing(true)
    setError('')
    setSuggestion(undefined)
    try { setSuggestion((await request<{ text: string }>(optimizePath, 'POST', { text, executorId: optimizer.executorId })).text) }
    catch (error) { setError(message(error)) }
    finally { setOptimizing(false) }
  }

  return <Dialog wide title={tr('run.editAgentPrompt')} note={tr('run.thisStageWillUseTheSaved')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('run.savePrompt')} submitDisabled={optimizing} onSubmit={() => save(text)}>
      <Field label={tr('config.promptBody')}><textarea autoFocus required rows={14} value={text} disabled={optimizing}
        onChange={event => { setText(event.target.value); setSuggestion(undefined); setError('') }} /></Field>
      {optimizer?.enabled && <div className="goal-optimizer">
        <div className="action-row">
          <button type="button" className="button compact" disabled={optimizing || tooLong || !text.trim()} onClick={() => void optimize()}>
            <Sparkles size={15} />{optimizing ? tr('tasks.optimizing') : tr('run.optimizePrompt')}
          </button>
          <span className="caption">{tooLong ? tr('run.optimizationLimit') : tr('run.sendPrompt', { executor: optimizer.executorName ?? tr('preferences.optimizer') })}</span>
        </div>
        <ErrorLine text={error} />
        {suggestion && <div className="optimizer-preview">
          <Field label={tr('run.promptSuggestions')}><textarea readOnly value={suggestion} rows={10} /></Field>
          <div className="action-row">
            <button type="button" className="button compact" onClick={() => setSuggestion(undefined)}>{tr('run.keepOriginal')}</button>
            <button type="button" className="button primary compact" onClick={() => { setText(suggestion); setSuggestion(undefined) }}>{tr('run.applySuggestion')}</button>
          </div>
        </div>}
      </div>}
    </EditForm>
  </Dialog>
}
