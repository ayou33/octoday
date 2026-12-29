import { tr, currentLocale } from '../i18n/index.ts'
import { engineGuides } from '../../shared/engines.ts'
import { proposalApproval } from '../../shared/proposal.ts'
import { ProposalContent } from './Transcript.tsx'
import { useId, useState } from 'react'
import { LoaderCircle, MessageSquare, Send, ShieldCheck, TriangleAlert } from 'lucide-react'
import type { Interaction } from '../../shared/contracts.ts'
import { DisclosureSummary, ErrorLine, Field } from '../components/ui.tsx'
import type { RecordData } from './log/run-text.ts'

const emptyReply = { choices: [] as string[], text: '', custom: false }

export function InteractionCard({ interaction, disabled, submitting, onAnswer, implementation }: {
  implementation?: 'session' | 'handoff'
  interaction: Interaction; disabled: boolean; submitting: boolean; onAnswer: (body: RecordData, onError: (error: string) => void) => void
}) {
  const trust = interaction.purpose === 'cursorTrust' || interaction.purpose === 'directoryTrust'
  const engine = engineGuides[interaction.trustProvider ?? 'cursor'].name
  const sensitive = interaction.sensitive
  const title = sensitive ? tr('run.restrictedAccess') : trust ? tr('run.directoryTrust', { engine }) : interaction.title
  const group = useId()
  const [replies, setReplies] = useState<Record<string, typeof emptyReply>>({})
  const [form, setForm] = useState(interaction.defaultValue ?? '')
  const [error, setError] = useState('')
  const questions = interaction.questions ?? []
  const questionRequest = interaction.type === 'question'
  const Icon = interaction.type === 'approval' ? ShieldCheck : MessageSquare
  const answerEntries = questions.map(question => {
    const reply = replies[question.id] ?? emptyReply
    const values = question.freeText && (reply.custom || !question.choices.length)
      ? (reply.text.trim() ? [reply.text] : [])
      : reply.choices
    return [question.id, values] as const
  })
  const answered = answerEntries.filter(([, values]) => values.length > 0).length
  const canSend = !disabled && answered === questions.length
  const hasText = questions.some(question => question.freeText)
  const proposal = proposalApproval(interaction)
  const write = proposal && implementation === 'handoff'
  const approveLabel = write ? tr('run.allowWritesAndImplement') : implementation ? tr('run.approveAndImplement') : tr('run.approveProposal')
  const legacyRaw = !proposal && interaction.type === 'approval' && !interaction.raw && /^[\[{]/.test(interaction.detail.trim())
  const raw = interaction.raw || (legacyRaw ? interaction.detail : '')
  const choices = sensitive
    ? [...(interaction.choices ?? [])].sort((left, right) => Number(left.id === sensitive.allow) - Number(right.id === sensitive.allow))
    : interaction.choices ?? []
  const actions = <div className="action-row interaction-actions">{choices.map((choice, index) =>
    <button type="button" key={choice.id} disabled={disabled} className={`button ${(sensitive ? choice.id === sensitive.allow : index === 0) ? 'primary' : ''}`}
      onClick={() => send({ choice: choice.id, value: form, write: write && choice.id === 'accepted' ? true : undefined })}>{proposal ? choice.id === 'accepted' ? approveLabel : tr('run.rejectProposal') : trust ? tr(choice.id === 'trust' ? 'run.trustAndContinue' : 'run.denyAndStop') : sensitive ? tr(choice.id === sensitive.allow ? 'run.confirmRestricted' : 'run.declineRestricted') : choice.label}</button>)}</div>

  function update(id: string, patch: Partial<typeof emptyReply>) {
    setReplies(current => ({ ...current, [id]: { ...(current[id] ?? emptyReply), ...patch } }))
  }

  function send(body: RecordData) {
    if (disabled) return
    setError('')
    onAnswer(body, setError)
  }

  return <form className={`interaction interaction--${interaction.type}${sensitive ? ' interaction--sensitive' : ''}`} aria-label={title} onSubmit={event => {
    event.preventDefault()
    if (questionRequest && canSend) send({ answers: Object.fromEntries(answerEntries) })
  }} onKeyDown={event => {
    if (!questionRequest || event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    if (canSend && !event.repeat) event.currentTarget.requestSubmit()
  }}>
    <div className="icon-heading"><Icon size={20} aria-hidden="true" /><h3>{proposal && tr('run.reviewProposal') + ' '}{title}</h3></div>
    <div className="interaction-body">
      {trust && <p>{tr('run.directoryTrustHint', { engine })}</p>}
      {proposal ? <ProposalContent text={interaction.detail} /> : interaction.detail && !legacyRaw && <p className="interaction-description">{sensitive ? (sensitive.operation === 'command' ? tr('run.restrictedCommand')
        : sensitive.operation === 'permission' ? tr('run.restrictedTurn') : tr('run.restrictedFile')) : interaction.detail}</p>}
      {!!interaction.fields?.length && <dl className="approval-fields">{interaction.fields.map(({ label, value, code }) =>
        <div key={label}><dt>{label}</dt><dd className={code ? 'mono' : undefined}>{value}</dd></div>)}</dl>}
      {interaction.change && <details className="resource-detail">
        <DisclosureSummary>{tr('run.viewDiff')} {interaction.change.beforeBytes.toLocaleString(currentLocale().locale)} → {interaction.change.afterBytes.toLocaleString(currentLocale().locale)} {tr('run.bytes')}</DisclosureSummary>
        <pre className="approval-diff">{interaction.change.preview}</pre>
      </details>}
      {raw && <details className="resource-detail"><DisclosureSummary>{tr('run.viewOriginalRequest')}</DisclosureSummary><pre>{raw}</pre></details>}
      {interaction.type === 'form' && <Field label={tr('run.jsonReply')}><textarea rows={5} className="mono" value={form} readOnly={disabled}
        onChange={event => setForm(event.target.value)} /></Field>}
      {questions.map((question, index) => {
        const reply = replies[question.id] ?? emptyReply
        const name = `${group}-${index}`
        const hasChoices = question.choices.length > 0
        const textLabel = hasChoices ? tr('run.replyTitle', { name: question.label }) : question.label
        return <fieldset className="question" key={question.id} disabled={disabled}>
          <legend>{question.label}</legend>
          {question.choices.map(choice => <label className="checkbox question-choice" key={choice.id}>
            <input type={question.multiple ? 'checkbox' : 'radio'} name={name}
              checked={!reply.custom && reply.choices.includes(choice.id)} onChange={event => {
                let choices = [choice.id]
                if (!reply.custom && question.multiple) choices = event.target.checked
                  ? [...reply.choices, choice.id] : reply.choices.filter(id => id !== choice.id)
                update(question.id, { choices, custom: false })
              }} /><span>{choice.label}</span>
          </label>)}
          {question.freeText && hasChoices && <label className="checkbox question-choice">
            <input type={question.multiple ? 'checkbox' : 'radio'} name={name} checked={reply.custom}
              onChange={event => update(question.id, { custom: event.target.checked })} /><span>{question.multiple ? tr('run.textRepliesOnly') : tr('run.replyWithText')}</span>
          </label>}
          {question.freeText && (reply.custom || !hasChoices) && (question.secret
            ? <input type="password" aria-label={textLabel} autoComplete="off" placeholder={tr('run.enterReply')} value={reply.text}
                onChange={event => update(question.id, { text: event.target.value })} />
            : <textarea rows={3} aria-label={textLabel} placeholder={tr('run.enterReply')} value={reply.text}
                onChange={event => update(question.id, { text: event.target.value })} />)}
        </fieldset>
      })}
    </div>
    <ErrorLine text={error} />
    {write && <p className="caption">{tr('run.approvalQueuesANewTaskWith')}</p>}
    {questionRequest ? <div className="interaction-reply-actions">
      {questions.length > 1 && <span className="caption" role="status">{tr('run.answered')} {answered} / {questions.length}</span>}
      <div className="action-row">
        {hasText && <span className="caption reply-shortcut">{tr('run.ctrlEnterToSend')}</span>}
        <button type="submit" className="button primary" disabled={!canSend} aria-keyshortcuts="Control+Enter Meta+Enter">
          {submitting ? <LoaderCircle size={15} className="run-status-spinner" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
          {submitting ? tr('run.sending') : tr('run.sendReply')}
        </button>
      </div>
    </div> : sensitive ? <div className="interaction-sensitive-footer">
      <p className="interaction-risk-note"><TriangleAlert size={14} aria-hidden="true" />{tr('tasks.sameOsProcessRisk')}</p>
      {actions}
    </div> : actions}
  </form>
}
