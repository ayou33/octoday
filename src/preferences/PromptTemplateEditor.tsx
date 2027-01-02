import { Select } from '../components/Select.tsx'
import { promptLabel, promptVariables } from '../i18n/catalog.ts'
import { tr, currentLocale } from '../i18n/index.ts'
import { useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { PromptTemplateDetail, PromptTemplateVersion } from '../../shared/prompt-templates.ts'
import { promptTemplateError, renderPromptTemplate } from '../../shared/prompt-templates.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, ErrorLine, Field, FoldChevron, message } from '../components/ui.tsx'

const sourceLabels = { get builtin() { return tr('config.builtIn') }, get global() { return tr('config.global') }, get project() { return tr('projects.project') }, get trial() { return tr('preferences.oneTimeTrial') } }
export const sourceDescriptions = { get builtin() { return tr('preferences.systemDefault') }, get global() { return tr('preferences.globalDefault') }, get project() { return tr('preferences.projectOverride') }, get trial() { return tr('preferences.oneTimeTrial') } }
const taskTemplateNotes: Record<string, string> = {
  get 'task-fresh'() { return tr('preferences.sentToTheAgentAtThe') },
  get 'task-resume'() { return tr('preferences.resumePromptHint') },
  get 'task-test'() { return tr('preferences.usedToInterpretCompletedTests') },
  get 'api-agent'() { return tr('preferences.definesTheAgentRoleAndWorkflow') },
}

const automaticContent = (label: string) => `{{${tr('config.variablePrefix')} ${label}}}`
const variableReference = /{{\s*([\w-]+)\s*}}/g
export const formatPromptBody = (body: string, labels: Record<string, string> = {}) => body.replace(variableReference,
  (match, key: string) => Object.hasOwn(labels, key) ? automaticContent(labels[key]) : match)

export function promptTemplatePath(id: string, project?: string) {
  const base = `/prompt-templates/${encodeURIComponent(id)}`
  return project ? `${base}?projectId=${encodeURIComponent(project)}` : base
}

export function promptVersionLabel(version: PromptTemplateVersion) {
  return `${sourceLabels[version.source]} · ${version.id.slice(-8)}`
}

export function PromptTemplateEditor({ id, projectId, projectName, version, output, optimizer, close, trial, renderForAttempt, onSaved }: {
  id: string; projectId?: string; projectName?: string; version?: PromptTemplateVersion; output?: string
  optimizer?: PromptOptimizerSettings; close: () => void; trial?: (body: string) => Promise<void>
  renderForAttempt?: (body: string) => Promise<string>
  onSaved?: () => void
}) {
  const [scope, setScope] = useState(projectId ?? '')
  const [detail, setDetail] = useState<PromptTemplateDetail>()
  const [body, setBody] = useState(version?.body ?? '')
  const [feedback, setFeedback] = useState('')
  const [example, setExample] = useState('')
  const [selectedOutput, setSelectedOutput] = useState('')
  const [suggestion, setSuggestion] = useState('')
  const [rendered, setRendered] = useState<{ body: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [showSource, setShowSource] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const base = `/prompt-templates/${encodeURIComponent(id)}`
  const path = promptTemplatePath(id, scope)
  const definition = detail?.definition
  const validation = definition && promptTemplateError(definition, body)
  const variableLabels = promptVariables(definition?.variables)
  const variables = Object.entries(variableLabels)
  const labelsToKeys = new Map(variables.map(([key, label]) => [automaticContent(label), key]))
  const display = (text: string) => showSource ? text : formatPromptBody(text, variableLabels)
  const editableBody = display(body)
  const baseline = version ?? detail?.effective
  const preview = renderPromptTemplate(body, Object.fromEntries(variables.map(([key, label]) =>
    [key, key === 'protocol' ? definition?.contract ?? '' : `【${label}】`])))
  const usedVariables = new Set([...body.matchAll(variableReference)].map(match => match[1]))
  const missingVariables = variables.filter(([key]) => !usedVariables.has(key))
  const scopeName = projectName ?? tr('preferences.currentProject')
  const scopeNote = scope ? tr('preferences.projectDefault', { project: scopeName })
    : definition?.project ? tr('preferences.inheritedDefaultHint') : tr('preferences.appliesNextTimeYouUseThis')

  useEffect(() => {
    let active = true
    void request<PromptTemplateDetail>(path).then(value => {
      if (!active) return
      setDetail(value)
      if (!version) setBody(value.effective.body)
      setError('')
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [path, version])

  async function act(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setSaved('')
    try { await run() }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function save(change: { body: string } | { activate: null }) {
    if (!detail) return
    const result = await request<PromptTemplateDetail>(path, 'PUT', { ...change, expected: detail.effective.id })
    setDetail(result)
    setBody(result.effective.body)
    setSaved('activate' in change ? tr('preferences.restored', { source: sourceDescriptions[result.effective.source] })
      : scope ? tr('preferences.savedProjectPrompt', { project: scopeName }) : tr('preferences.savedAsGlobalDefault'))
    onSaved?.()
  }

  function setDraft(text: string) {
    setBody(text)
    setSaved('')
  }

  function changeBody(text: string) {
    setDraft(showSource ? text : text.replace(/{{[^{}]+}}/g, match => {
      const key = labelsToKeys.get(match)
      return key ? `{{${key}}}` : match
    }))
  }

  function insertVariable(key: string) {
    const input = editor.current
    if (!input) return
    const start = input.selectionStart
    const token = display(`{{${key}}}`)
    const before = input.value.slice(0, start)
    const after = input.value.slice(start)
    const prefix = before && !/\s$/.test(before) ? '\n' : ''
    const suffix = after && !/^\s/.test(after) ? '\n' : ''
    changeBody(before + prefix + token + suffix + after)
    requestAnimationFrame(() => {
      input.focus()
      const caret = start + prefix.length + token.length
      input.setSelectionRange(caret, caret)
    })
  }

  return <Dialog wide title={definition ? tr('preferences.editorTitle', { name: promptLabel(definition) }) : tr('preferences.editPrompt')} note={taskTemplateNotes[id]}
    onClose={() => { if (!busy) close() }}>
    <EditForm onClose={() => { if (!busy) close() }} submitLabel={scope ? tr('preferences.saveAsProjectDefault') : tr('preferences.saveAsGlobalDefault')} submitDisabled={!detail || !!validation || busy}
      onSubmit={() => act(() => save({ body }))} onSave={trial ? () => act(() => trial(body)) : undefined}
      saveLabel={tr('preferences.tryAndRetryOnce')} saveDisabled={!detail || !!validation || busy}>
      {detail && <>
        <div className="prompt-editor-scope">
          {version && projectId && <Field label={tr('preferences.saveTo')}><Select value={scope} disabled={busy} onChange={event => {
            setDetail(undefined)
            setScope(event.target.value)
            setSaved('')
          }}>
            <option value={projectId}>{scopeName}</option><option value="">{tr('config.global')}</option>
          </Select></Field>}
          <p>{scopeNote}</p>
        </div>
        <Field label={tr('config.promptBody')} detail={variables.length ? tr('preferences.templateEditingHint') : undefined}>
          <textarea ref={editor} rows={10} required value={editableBody} disabled={busy} onChange={event => changeBody(event.target.value)} />
        </Field>
        {validation && <ErrorLine text={display(validation)} />}
        {trial && <p className="caption">{tr('preferences.trialWarning')}</p>}
        <details className="event-item">
          <summary>{tr('preferences.previewWhatTheAgentReceives')}<FoldChevron /></summary>
          <div className="stack prompt-template-content">
            {renderForAttempt && <button type="button" disabled={!!validation || busy} className="button compact"
              onClick={() => void act(async () => setRendered({ body, text: await renderForAttempt(body) }))}>{tr('preferences.previewWithTaskData')}</button>}
            {rendered?.body === body ? <Field label={tr('preferences.taskPreview')}><textarea rows={10} readOnly value={rendered.text} /></Field>
              : <Field label={definition?.variables?.protocol ? tr('preferences.exampleWithAllToolsActualTools') : tr('preferences.examplePreview')}><textarea rows={8} readOnly value={preview} /></Field>}
            {rendered?.body === body && <p className="caption">{tr('preferences.previewLimitations')}</p>}
            {definition?.contract && !definition.variables?.protocol && <Field label={tr('preferences.includedBuiltInRules')}>
              <textarea rows={4} readOnly value={definition.contract} />
            </Field>}
          </div>
        </details>
        {variables.length > 0 && <details className="event-item">
          <summary>{tr('preferences.automaticFields')}<FoldChevron /></summary>
          <div className="stack prompt-template-content">
            <p className="caption">{tr('preferences.insertEachFieldOnceKeepRequired')}</p>
            <div className="action-row">
              {missingVariables.map(([key, label]) => <button type="button" key={key} className="button compact" disabled={busy}
                onClick={() => insertVariable(key)}>{tr('preferences.insert')}{label}{definition?.required?.includes(key) && tr('preferences.required')}</button>)}
              {!missingVariables.length && <span className="caption">{tr('preferences.allFieldsAreAlreadyIncluded')}</span>}
            </div>
            <button type="button" className="button compact" disabled={busy}
              onClick={() => setShowSource(value => !value)}>{showSource ? tr('preferences.showChineseLabels') : tr('preferences.showVariableCodes')}</button>
          </div>
        </details>}
        <details className="event-item">
          <summary>{tr('preferences.previousVersions')}<FoldChevron /></summary>
          <div className="stack prompt-template-content">
            <p className="caption">{tr('preferences.currentDefault')}{sourceDescriptions[detail.effective.source]}{tr('preferences.prompt')}{version && tr('preferences.referencePrompt', { source: sourceDescriptions[version.source] })}</p>
            {detail.history.map(item => <div key={item.id} className="action-row">
              <span>{item.savedAt ? new Date(item.savedAt).toLocaleString(currentLocale().locale) : promptVersionLabel(item)}{item.id === detail.activeId && tr('preferences.current')}</span>
              <button type="button" className="button compact" disabled={busy} onClick={() => setDraft(item.body)}>{tr('preferences.loadIntoEditor')}</button>
            </div>)}
            <button type="button" className="button compact" disabled={busy} onClick={() => setDraft(detail.definition.body)}>
              {tr('preferences.loadBuiltInText')} </button>
            {detail.activeId && <button type="button" className="button compact" disabled={busy} onClick={() => void act(() => save({ activate: null }))}>
              {scope ? tr('preferences.resetOverride', { source: sourceDescriptions[detail.inherited.source] }) : tr('preferences.restoreSystemDefault')}
            </button>}
          </div>
        </details>
        {baseline && body !== baseline.body && <details className="event-item">
          <summary>{tr('preferences.compareChanges')}<FoldChevron /></summary>
          <div className="form-columns prompt-template-content">
            <Field label={tr('preferences.before')}><textarea rows={7} readOnly value={display(baseline.body)} /></Field>
            <Field label={tr('preferences.after')}><textarea rows={7} readOnly value={editableBody} /></Field>
          </div>
        </details>}
        {optimizer?.enabled && <details className="event-item">
          <summary><Sparkles size={15} /> {tr('preferences.improveWithAi')}<FoldChevron /></summary>
          <div className="stack prompt-template-content">
          <Field label={tr('preferences.whatShouldChange')}><textarea rows={3} maxLength={2000} value={feedback} disabled={busy}
            onChange={event => setFeedback(event.target.value)} /></Field>
          {output && <><Field label={tr('preferences.selectOutputExcerpt')}><textarea rows={5} readOnly value={output.slice(0, 12000)}
            onSelect={event => setSelectedOutput(event.currentTarget.value.slice(event.currentTarget.selectionStart, event.currentTarget.selectionEnd).slice(0, 3000))} /></Field>
            <button type="button" className="button compact" disabled={!selectedOutput || busy} onClick={() => setExample(selectedOutput)}>{tr('preferences.quoteSelection')}</button></>}
          <Field label={tr('preferences.feedbackExample')}><textarea rows={3} maxLength={3000} value={example} disabled={busy}
            onChange={event => setExample(event.target.value)} /></Field>
          <button type="button" className="button compact" disabled={busy || !feedback.trim()} onClick={() => void act(async () => {
            setSuggestion('')
            const result = await request<{ body: string }>(`${base}/suggest`, 'POST', { body, feedback, example, executorId: optimizer.executorId })
            setSuggestion(result.body)
          })}>{busy ? tr('preferences.processing') : tr('preferences.generateSuggestions')}</button>
          <p className="caption">{tr('preferences.feedbackRecipient')} {optimizer.executorName ?? tr('preferences.theConfiguredOptimizer')}。</p>
          {suggestion && <>
            <Field label={tr('preferences.currentDraft')}><textarea rows={7} readOnly value={editableBody} /></Field>
            <Field label={tr('tasks.optimizationSuggestions')}><textarea rows={7} readOnly value={display(suggestion)} /></Field>
            <button type="button" className="button compact" disabled={busy} onClick={() => { setDraft(suggestion); setSuggestion('') }}>{tr('preferences.replaceDraft')}</button>
          </>}
          </div>
        </details>}
      </>}
      {!detail && !error && <p className="caption" role="status">{tr('preferences.loadingPrompt')}</p>}
      <ErrorLine text={error} />
      {saved && <p className="caption" role="status">{saved}</p>}
    </EditForm>
  </Dialog>
}
