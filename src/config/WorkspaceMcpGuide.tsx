import { useEffect, useState } from 'react'
import type { WorkspaceCallsQuery } from '../../shared/workspaces.ts'
import { WorkspaceCallsView, WorkspaceUsageView } from './WorkspaceUsage.tsx'
import { BookOpen, Pencil, RotateCcw } from 'lucide-react'
import { guidanceLimit, workspaceMcpInstruction } from '../../shared/workspaces.ts'
import type { WorkspaceGuidance } from '../../shared/workspaces.ts'
import { workspaceTools } from '../../shared/workspace-tools.ts'
import { read, request } from '../api.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { Dialog, DisclosureSummary, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'
import { currentLocale, tr } from '../i18n/index.ts'
import './workspace-mcp-guide.css'

const path = '/workspace-guidance'

function ToolReference() {
  const tools = [
    [workspaceTools.context, tr('config.mcpContext'), tr('config.mcpContextArgs'), tr('config.mcpContextResult')],
    [workspaceTools.elements, tr('config.mcpElements'), tr('config.mcpElementsArgs'), tr('config.mcpElementsResult')],
    [workspaceTools.element, tr('config.mcpElement'), tr('config.mcpElementArgs'), tr('config.mcpElementResult')],
    [workspaceTools.tasks, tr('config.mcpTasks'), tr('config.mcpTasksArgs'), tr('config.mcpTasksResult')],
    [workspaceTools.task, tr('config.mcpTask'), tr('config.mcpTaskArgs'), tr('config.mcpTaskResult')],
  ] as const
  return <section className="panel">
    <div className="panel-header"><div><h2>{tr('config.mcpTools')} <span className="chip">{tools.length.toLocaleString(currentLocale().locale)}</span></h2>
      <p>{tr('config.mcpWorkspace')}</p></div></div>
    {tools.map(([call, title, args, result]) => <details key={call.name} className="mcp-guide-tool">
      <DisclosureSummary><code>{call.name}</code><span>{title}</span></DisclosureSummary>
      <dl>
        <dt>{tr('config.mcpParameters')}</dt><dd>{args}</dd>
        <dt>{tr('config.mcpReturns')}</dt><dd>{result}</dd>
        <dt>{tr('config.mcpSample')}</dt><dd><code>{JSON.stringify(call)}</code></dd>
      </dl>
    </details>)}
  </section>
}

export function WorkspaceMcpGuide() {
  const [guide, setGuide] = useState<WorkspaceGuidance>()
  const [draft, setDraft] = useState<string>()
  const [setup, setSetup] = useState(false)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [copyError, setCopyError] = useState('')
  const [section, setSection] = useState<'guide' | 'usage' | 'calls'>('guide')
  const [callsQuery, setCallsQuery] = useState<WorkspaceCallsQuery>({})
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void read<WorkspaceGuidance>(path, controller.signal).then(setGuide).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [retry])

  const close = () => setDraft(undefined)
  const copyFeedback = { onStart: () => setCopyError(''), onError: (error: unknown) => setCopyError(message(error)) }
  return <div className="stack mcp-guide">
    <div className="segmented-tabs" role="tablist" aria-label={tr('config.mcpTitle')}>
      {([['guide', 'config.mcpTabGuide'], ['usage', 'config.mcpTabUsage'], ['calls', 'config.mcpTabCalls']] as const).map(([key, label]) =>
        <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'active' : undefined}
          onClick={() => setSection(key)}>{tr(label)}</button>)}
    </div>
    {section === 'guide' && <>
    <section className="panel panel-header">
      <div><h2>{tr('config.mcpTitle')} <span className="chip">{tr('config.mcpLocal')}</span></h2><p>{tr('config.mcpIntro')}</p></div>
      <button type="button" className="button" onClick={() => setSetup(true)}><BookOpen size={15} />{tr('config.mcpSetup')}</button>
    </section>
    <section className="panel">
      <div className="panel-header">
        <h2>{tr('config.mcpGuide')}</h2>
        <div className="action-row">
          <CopyButton text={guide?.instructions ?? ''} disabled={!guide} label={tr('config.mcpCopy')} {...copyFeedback} />
          <button type="button" className="button primary" disabled={!guide} onClick={() => setDraft(guide?.custom)}>
            <Pencil size={15} />{tr('config.mcpEdit')}</button>
        </div>
      </div>
      <div className="mcp-guide-body">
        <p className="caption">{tr('config.mcpScopeHint')}</p>
        <details><DisclosureSummary>{tr('config.mcpBuiltIn')}</DisclosureSummary><p>{workspaceMcpInstruction}</p></details>
        {guide?.custom && <div><strong>{tr('config.mcpCustom')}</strong><p>{guide.custom}</p></div>}
        {error ? <div className="action-row"><ErrorLine text={error} /><button className="button" onClick={() => setRetry(value => value + 1)}>{tr('config.mcpRetry')}</button></div>
          : !guide && <p role="status">{tr('config.mcpGuideLoading')}</p>}
      </div>
    </section>
    {copyError && <ErrorLine text={copyError} />}
    <ToolReference />
    <section className="panel">
      <div className="panel-header"><h2>{tr('config.mcpExamples')}</h2></div>
      {(['config.mcpStart', 'config.mcpFind', 'config.mcpContinue', 'config.mcpProgressExample'] as const).map(key =>
        <div className="mcp-guide-example" key={key}><span>{tr(key)}</span>
          <CopyButton text={tr(key)} label={tr('config.mcpCopyExample')} className="icon-button" hideLabel {...copyFeedback} /></div>)}
    </section>
    {setup && <Dialog title={tr('config.mcpSetup')} onClose={() => setSetup(false)}>
      <div className="dialog-body stack">
        <p>{tr('config.mcpSetupStart')}</p>
        <div><strong>{tr('config.mcpAuto')}</strong><p>{tr('config.mcpAutoSteps')}</p></div>
        <div><strong>{tr('config.mcpManualTitle')}</strong><p>{tr('config.mcpManualSteps')}</p></div>
        <p className="caption">{tr('config.mcpVerify')}</p>
      </div>
    </Dialog>}
    {guide && draft !== undefined && <Dialog title={tr('config.mcpEdit')} onClose={close}>
      <EditForm onClose={close} submitLabel={tr('common.save')} submitDisabled={draft.trim() === guide.custom}
        onSubmit={async () => {
          setGuide(await request<WorkspaceGuidance>(path, 'PUT', { expected: guide.custom, custom: draft }))
          close()
        }}>
        <Field label={tr('config.mcpCustom')} detail={tr('config.mcpPrivacy')}>
          <textarea autoFocus rows={7} maxLength={guidanceLimit} value={draft} onChange={event => setDraft(event.target.value)} />
        </Field>
        <div className="action-row">
          <button type="button" className="button" disabled={!draft} onClick={() => setDraft('')}><RotateCcw size={15} />{tr('config.mcpReset')}</button>
          {guide.custom && !draft.trim() && <span role="status" className="caption">{tr('config.mcpResetHint')}</span>}
        </div>
      </EditForm>
    </Dialog>}
    </>}
    {section === 'usage' && <WorkspaceUsageView onShowCalls={query => { setCallsQuery(query); setSection('calls') }} />}
    {section === 'calls' && <WorkspaceCallsView filters={callsQuery} onFilters={setCallsQuery} />}
  </div>
}
