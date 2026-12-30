import { accessTargets } from '../../shared/access-targets.ts'
import { approvalLabels } from '../i18n/labels.ts'
import { currentLocale, tr } from '../i18n/index.ts'
import { claudeDenialReason } from '../../shared/permission-denial.ts'
import { proposalBody } from '../../shared/proposal.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowUpRight, Bot, Brain, ChevronRight, ClipboardList, Download, FlaskConical, Send, Terminal, User } from 'lucide-react'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import type { InlineImage } from '../../shared/goal-images.ts'
import { downloadText, snippetName } from './download-text.ts'
import { fencedCodeFromNode } from './markdown-code.ts'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitHandoff } from '../../shared/continuations.ts'
import type { Handoff } from '../../shared/continuations.ts'
import { approvalDetail, details, groupSystemLogs, placeReplies, progressParts, readable, systemLogSummary, textOf } from './log/run-text.ts'
import type { Frame, RecordData, SystemLogView } from './log/run-text.ts'
import type { RunActivity } from './log/run-log.ts'
import { ThreeBodyIcon } from './ThreeBodyIcon.tsx'
import { FoldChevron } from '../components/ui.tsx'
import { request } from '../api.ts'

export type ExpandSignal = { version: number; open: boolean }

const itemLabels: Record<string, string> = {
  get commandExecution() { return tr('run.runCommand') }, get fileChange() { return tr('run.fileChanges') }, get mcpToolCall() { return tr('run.mcpTool') }, get dynamicToolCall() { return tr('run.toolCall') },
  get reasoning() { return tr('run.reasoningSummary') }, get plan() { return tr('run.executionPlan') }, get tool_call() { return tr('run.toolCall') }, get tool_call_update() { return tr('run.toolUpdate') },
  get webSearch() { return tr('run.webSearch') }, get 'turn/diff/updated'() { return tr('run.fileDiff') }, get 'turn/plan/updated'() { return tr('run.executionPlan') }, get 'cursor/update_todos'() { return tr('run.executionPlan') },
  get 'cursor/task'() { return tr('run.subtask') }, get 'cursor/generate_image'() { return tr('run.generateImage') },
  get 'item/commandExecution/outputDelta'() { return tr('run.runCommand') }, get 'item/fileChange/outputDelta'() { return tr('run.fileChanges') },
  get agent_thought_chunk() { return tr('run.thoughtSummary') }, get error() { return tr('run.agentEvent') },
}

const statusMap: Record<string, { label: string; tone?: 'ok' | 'warn' | 'danger' }> = {
  in_progress: { get label() { return tr('common.active') }, tone: 'warn' },
  inProgress: { get label() { return tr('common.active') }, tone: 'warn' },
  pending: { get label() { return tr('run.waiting') }, tone: 'warn' },
  completed: { get label() { return tr('common.completed') }, tone: 'ok' },
  succeeded: { get label() { return tr('common.completed') }, tone: 'ok' },
  failed: { get label() { return tr('common.failed') }, tone: 'danger' },
  error: { get label() { return tr('common.failed') }, tone: 'danger' },
  cancelled: { get label() { return tr('run.canceled') } },
  declined: { get label() { return tr('run.denied') }, tone: 'danger' },
}

const changeKindLabels: Record<string, string> = {
  get add() { return tr('run.added') }, get added() { return tr('run.added') }, get create() { return tr('run.added') },
  get modify() { return tr('run.modified') }, get modified() { return tr('run.modified') }, get update() { return tr('run.modified') },
  get delete() { return tr('tasks.delete') }, get deleted() { return tr('tasks.delete') }, get remove() { return tr('tasks.delete') },
}

function previewText(value: string, limit = 72) {
  const clean = readable(value).replace(/\s+/g, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

function firstText(data: RecordData, keys: string[]) {
  for (const key of keys) {
    const value = textOf(data[key])
    if (value) return value
  }
  return ''
}

function extractPlanItems(data: RecordData) {
  const raw = Array.isArray(data.entries) ? data.entries : Array.isArray(data.plan) ? data.plan : Array.isArray(data.todos) ? data.todos : []
  return raw.map(entry => {
    const item = details(entry)
    return {
      text: firstText(item, ['content', 'step', 'title', 'text']) || JSON.stringify(entry),
      status: textOf(item.status),
    }
  }).filter(item => item.text)
}

function extractFileChanges(data: RecordData) {
  if (!Array.isArray(data.changes)) return []
  return data.changes.map(entry => {
    const item = details(entry)
    return {
      path: firstText(item, ['path', 'filePath']),
      kind: textOf(item.kind),
      diff: textOf(item.diff),
    }
  }).filter(item => item.path || item.diff)
}

function extractThoughtText(data: RecordData, text?: string) {
  if (text) return text
  const parts: string[] = []
  if (Array.isArray(data.summary)) parts.push(...data.summary.map(item => typeof item === 'string' ? item : textOf(details(item).text)))
  else if (typeof data.summary === 'string') parts.push(data.summary)
  if (Array.isArray(data.content)) parts.push(...data.content.map(item => typeof item === 'string' ? item : textOf(details(item).text)))
  else if (typeof data.content === 'string') parts.push(data.content)
  else if (textOf(details(data.content).text)) parts.push(textOf(details(data.content).text))
  return parts.filter(Boolean).join('\n\n')
}

function AgentItem({ frame, expandSignal }: { frame: Frame; expandSignal?: ExpandSignal }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (expandSignal && expandSignal.version > 0 && ref.current) ref.current.open = expandSignal.open
  }, [expandSignal])

  const { data, title, text } = frame
  const type = textOf(data.type ?? data.sessionUpdate) || title
  const denied = data.status === 'failed' && claudeDenialReason(data.rawOutput)
  const label = denied ? tr('run.autoDenied') : itemLabels[type] || type
  const rawInput = details(data.rawInput)
  const rawStatus = textOf(data.status)
  const statusInfo = statusMap[rawStatus] ?? (rawStatus ? { label: rawStatus } : undefined)
  const isThought = type === 'agent_thought_chunk' || type === 'reasoning'
  const planItems = extractPlanItems(data)
  const fileChanges = extractFileChanges(data)
  const thoughtText = isThought ? extractThoughtText(data, text) : ''

  const locations = Array.isArray(data.locations) ? data.locations.map(loc => textOf(details(loc).path)).filter(Boolean) : []
  const mcpName = type === 'mcpToolCall' ? [textOf(data.server), textOf(data.tool)].filter(Boolean).join(' / ') : ''
  let summaryName = mcpName
    || firstText(data, ['title', 'command'])
    || firstText(rawInput, ['command', 'cmd', 'path', 'filePath', 'file_path', 'pattern', 'query', 'url'])
    || locations[0]
    || firstText(data, ['query', 'tool'])
  if (!summaryName && fileChanges.length) {
    summaryName = fileChanges.length === 1 ? fileChanges[0].path : tr('run.fileList', { first: fileChanges[0].path, count: fileChanges.length })
  }
  if (!summaryName && planItems.length) {
    const doneCount = planItems.filter(item => item.status === 'completed').length
    summaryName = tr('run.itemProgress', { done: doneCount, total: planItems.length })
  }
  if (!summaryName && thoughtText) {
    summaryName = previewText(thoughtText, 76)
  }
  if (!summaryName) summaryName = textOf(data.kind)

  const content = Array.isArray(data.content) ? data.content.map(value => {
    const item = details(value)
    return item.type === 'diff' ? [item.path, item.newText].filter(Boolean).join('\n') : textOf(details(item.content).text)
  }).filter(Boolean).join('\n') : textOf(details(data.content).text)
  const rawOutput = details(data.rawOutput)
  const errorText = textOf(data.error) || textOf(details(data.error).message)
  const output = isThought ? '' : textOf(data.aggregatedOutput ?? data.diff)
    || text
    || (data.status === 'failed' && textOf(data.rawOutput))
    || content
    || [textOf(rawOutput.stdout), textOf(rawOutput.stderr)].filter(Boolean).join('\n')
    || errorText

  const hasStructured = Boolean(thoughtText || planItems.length || fileChanges.length || output)

  return <details className={isThought ? 'event-item event-thought' : 'event-item'} ref={ref}>
    <summary>
      {isThought ? <Brain size={15} /> : <Terminal size={15} />}
      <strong>{label}</strong>
      {summaryName && (isThought
        ? <span className="ellipsis event-summary-text">{summaryName}</span>
        : <code className="ellipsis">{summaryName}</code>)}
      {statusInfo && <span className={`chip${statusInfo.tone ? ` ${statusInfo.tone}` : ''}`}>{statusInfo.label}</span>}
      <FoldChevron />
    </summary>
    {thoughtText && <div className="thought-body"><MessageText text={readable(thoughtText)} /></div>}
    {planItems.length > 0 && <ul className="plan-item-list">
      {planItems.map((item, index) => {
        const badge = statusMap[item.status]
        return <li key={index}>
          <span className={`chip${badge?.tone ? ` ${badge.tone}` : ''}`}>{badge?.label || item.status || tr('run.pending')}</span>
          <span>{item.text}</span>
        </li>
      })}
    </ul>}
    {fileChanges.length > 0 && <div className="file-change-items">
      {fileChanges.map((item, index) => <div className="file-change-item" key={index}>
        <div className="file-change-item-head">
          <code>{item.path || tr('run.fileChanges')}</code>
          {item.kind && <span className="chip">{changeKindLabels[item.kind] || item.kind}</span>}
        </div>
        {item.diff && <pre className="console">{readable(item.diff)}</pre>}
      </div>)}
    </div>}
    {output && <pre className="console">{readable(output)}</pre>}
    {hasStructured
      ? <details className="event-raw-toggle"><summary>{tr('run.rawPayload')}<FoldChevron /></summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
      : <pre>{JSON.stringify(data, null, 2)}</pre>}
  </details>
}

function DownloadButton({ filename, text, label, hideLabel = false, iconSize = 13 }: {
  filename: string; text: string; label?: string; hideLabel?: boolean; iconSize?: number
}) {
  const title = `${tr('components.downloads')} ${filename}`
  const icon = hideLabel || !label
  const name = label ?? title
  return <button type="button" className={`result-download${icon ? ' result-icon-action' : ''}`}
    title={icon ? name : title} aria-label={name} onClick={() => downloadText(filename, text)}>
    <Download size={iconSize} aria-hidden="true" />{!icon && label}
  </button>
}

function ReplyActions({ filename, text, progress }: { filename: string; text: string; progress?: boolean }) {
  const [failed, setFailed] = useState(false)
  const copyLabel = progress ? tr('run.copyProgress') : tr('run.copyReply')
  return <div className="action-row result-actions" role="group" aria-label={progress ? tr('run.progressActions') : tr('run.replyActions')}>
    <DownloadButton filename={filename} text={text} label={progress ? tr('run.downloadProgress') : tr('run.downloadReply')} hideLabel iconSize={14} />
    <CopyButton text={text} label={copyLabel} title={copyLabel} className="result-download result-icon-action"
      iconSize={14} hideLabel onStart={() => setFailed(false)} onError={() => setFailed(true)} />
    {failed && <span role="alert">{tr('run.replyClipboardFailure')}</span>}
  </div>
}

function SnippetActions({ language, text }: { language: string; text: string }) {
  return <span className="result-snippet-actions">
    <DownloadButton filename={snippetName(language)} text={text} />
    <CopyButton text={text} label={tr('run.copyCode')} title={tr('run.copyCode')} className="result-download result-icon-action"
      iconSize={13} hideLabel onError={() => undefined} />
  </span>
}

export function MessageText({ text, filename, snippetDownloads = !!filename }: { text: string; filename?: string; snippetDownloads?: boolean }) {
  return <div className="markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    pre: ({ node, children }) => {
      const fenced = snippetDownloads ? fencedCodeFromNode(node?.children[0]) : undefined
      if (!fenced) return <pre>{children}</pre>
      const { language, text: code, citation, incomplete } = fenced
      const label = citation
        ? tr('run.codeCitation', { name: citation.name, start: citation.start, end: citation.end })
        : (language || tr('projects.text'))
      return <div className="result-snippet" data-incomplete={incomplete || undefined}>
        <div>
          <span title={citation?.path}>{label}</span>
          <SnippetActions language={language || (citation ? 'txt' : '')} text={code} />
        </div>
        <pre><code className={language ? `language-${language}` : undefined}>{code}</code></pre>
        {incomplete && <p className="result-snippet-note">{citation
          ? tr('run.codeCitationIncomplete')
          : tr('run.codeExcerptIncomplete')}</p>}
      </div>
    },
    img: ({ alt }) => <span>{alt}</span>,
    a: ({ node: _node, children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}<ArrowUpRight size={12} aria-hidden="true" /></a>,
    table: ({ node: _node, ...props }) => <div className="markdown-table"><table {...props} /></div>,
  }}>{text}</Markdown>
    {filename && <ReplyActions filename={filename} text={text} />}
  </div>
}

export function HandoffSummary({ handoff }: { handoff: Handoff }) {
  return <details className="event-item"><summary>{tr('run.handoff')}<FoldChevron /></summary>
    <dl className="project-facts handoff-facts">
      {[[tr('common.completed'), handoff.changes], [tr('run.constraints'), handoff.constraints], [tr('run.relevantFiles'), handoff.files], [tr('run.verification'), handoff.verification]].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value || tr('run.notRecorded')}</dd></div>)}
    </dl>
  </details>
}

export function ProposalContent({ text }: { text: string }) {
  const [failed, setFailed] = useState(false)
  return <div className="proposal-content">
    <MessageText text={text} snippetDownloads />
    <div className="action-row">
      <DownloadButton filename={tr('run.proposalMd')} text={text} />
      <CopyButton text={text} label={tr('run.copyProposal')} className="result-download" onStart={() => setFailed(false)} onError={() => setFailed(true)} />
    </div>
    {failed && <span role="alert">{tr('run.proposalClipboardFailure')}</span>}
  </div>
}

export function AgentResult({ text, handoff, final = false, pending = false }: { text: string; handoff?: Handoff; final?: boolean; pending?: boolean }) {
  const output = splitHandoff(readable(text))
  const summary = handoff ?? output.handoff
  const proposal = proposalBody(output.text)
  const reply = final || pending
  const showHead = reply && !!output.text && !proposal
  const inlineActions = !reply && !!output.text && !proposal
  return <div className={`agent-result${reply ? ' agent-reply' : ''}${inlineActions ? ' has-inline-actions' : ''}`} data-final-reply={final ? '' : undefined}>
    {showHead && <div className="agent-reply-head">
      <strong className="agent-reply-title">{final ? tr('run.finalReply') : tr('run.replyInProgress')}</strong>
      {final && <ReplyActions filename={tr('run.replyMd')} text={output.text} />}
    </div>}
    {inlineActions && <ReplyActions filename={tr('run.replyMd')} text={output.text} />}
    {proposal ? <section className="proposal-card"><strong>{tr('run.implementProposal')}</strong><ProposalContent text={proposal} /></section>
      : output.text && <MessageText text={output.text} snippetDownloads />}
    {summary && <HandoffSummary handoff={summary} />}
  </div>
}

const activityLabels: Record<RunActivity, string> = { get thinking() { return tr('run.thinking') }, get output() { return tr('run.writing') }, get executing() { return tr('run.executing') } }

export type TranscriptInput = { text: string; runId: string; goalImages?: InlineImage[] }

function UserInputCard({ input }: { input: TranscriptInput }) {
  const preview = input.text.replace(/\s+/g, ' ').trim()
  return <details className="user-input">
    <summary>
      <User size={14} aria-hidden="true" />
      <strong className="user-input-label">{tr('run.userInput')}</strong>
      {preview && <span className="user-input-preview">{preview}</span>}
      <FoldChevron />
    </summary>
    <div className="user-input-body">
      {input.goalImages?.length
        ? <RichTextContent value={taskGoalValue({ id: input.runId, goal: input.text, goalImages: input.goalImages })} />
        : <MessageText text={input.text} />}
    </div>
  </details>
}

function TimelineReply({ frame, final, pending, live }: { frame: Frame; final: boolean; pending: boolean; live: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const parts = progressParts(frame, live)
  if (!parts) return <AgentResult text={frame.text ?? ''} final={final} pending={pending} />
  const { rows, progress, reply } = parts
  const hidden = Math.max(0, rows.length - 5)
  const locale = currentLocale().locale
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  const visibleRows = rows.slice(expanded ? 0 : hidden)
  const minuteOf = (at: string) => {
    const parsed = Date.parse(at)
    return Number.isFinite(parsed) ? Math.floor(parsed / 60_000) : undefined
  }
  return <div className="agent-result">
    <div className={live ? 'agent-progress is-live' : 'agent-progress'}>
      <div className="agent-progress-head">
        <strong className="agent-progress-title">{tr('run.progressTitle')}</strong>
        <span className="agent-progress-count">{tr('run.progressCount', { count: rows.length.toLocaleString(locale) })}</span>
        {hidden > 0 && <button type="button" className="agent-progress-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronRight size={14} aria-hidden="true" />
          {expanded ? tr('run.collapseProgress') : tr('run.earlierProgress', { count: hidden.toLocaleString(locale) })}
        </button>}
        <ReplyActions progress filename="progress.md" text={progress} />
      </div>
      <div className="agent-progress-rows">
        {visibleRows.map((row, index) => {
          const minute = minuteOf(row.at)
          const repeated = index > 0 && minute !== undefined && minute === minuteOf(visibleRows[index - 1].at)
          return <div className="agent-progress-row" key={row.offset}>
            <time dateTime={row.at}>{minute === undefined ? '' : repeated ? <span className="agent-progress-dot" aria-hidden="true" /> : clock.format(new Date(row.at))}</time>
            <span className="agent-progress-node" aria-hidden="true" />
            <div className="agent-progress-content"><MessageText text={readable(row.text)} snippetDownloads /></div>
          </div>
        })}
      </div>
    </div>
    {reply && <AgentResult text={reply} final={final} />}
  </div>
}

function accessSummary(data: Frame['data']) {
  return tr('run.accessDecisionDetail', { engine: textOf(data.provider),
    category: data.category === 'secret' ? tr('run.secretAccess') : tr('run.restrictedAccess'),
    decision: data.decision === 'confirm' ? tr('run.waitRestricted') : data.decision === 'allow-once'
      ? tr('run.confirmRestricted') : data.decision === 'deny' ? tr('run.declineRestricted') : '—' })
}

function AccessFields({ data }: { data: Frame['data'] }) {
  const { operation, mode, requestId, targets } = data
  const labels = {
    environment: tr('run.targetEnvironment'), browserCookies: tr('run.targetCookies'),
    browserPasswords: tr('run.targetPasswords'), certificate: tr('run.targetCertificate'),
    home: tr('run.targetHome'), root: tr('run.targetRoot'),
  }
  const names = accessTargets.filter(name => Array.isArray(targets) && targets.includes(name))
    .map(name => Object.hasOwn(labels, name) ? labels[name as keyof typeof labels] : name)

  const action = operation === 'file' ? tr('run.accessFile') : operation === 'command' ? tr('run.accessCommand')
    : operation === 'permission' ? tr('run.accessPermission') : undefined
  return <dl className="system-event-fields">
    <div><dt>{tr('run.accessTarget')}</dt><dd>{names.length ? names.join(' · ')
      : Array.isArray(targets) ? tr('run.targetUnknown') : tr('run.targetMissing')}</dd></div>
    {action && <div><dt>{tr('run.accessOperation')}</dt><dd>{action}</dd></div>}
    {(mode === 'manual' || mode === 'auto-approve' || mode === 'auto-deny') &&
      <div><dt>{tr('tasks.approvalMode')}</dt><dd>{approvalLabels[mode]}</dd></div>}
    {typeof requestId === 'string' && /^[a-f0-9-]{36}$/i.test(requestId) &&
      <div><dt>{tr('run.accessRequestId')}</dt><dd className="mono">{requestId}</dd></div>}
  </dl>
}

function WebVerificationRow({ frame }: { frame: Frame }) {
  const data = frame.data
  const state = textOf(data.state) || 'failed'
  const verificationId = textOf(data.id)
  const expiresAt = Number(data.expiresAt ?? 0)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (state !== 'waiting') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state])
  const seconds = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0
  const text = state === 'waiting' ? tr('run.webVerificationWaiting', { seconds: seconds.toLocaleString(currentLocale().locale) })
    : state === 'resumed' ? tr('run.webVerificationResumed')
    : state === 'cancelled' ? tr('run.webVerificationCancelled')
    : state === 'timeout' ? tr('run.webVerificationTimeout')
    : tr('run.webVerificationFailed')
  async function act(operation: 'continue' | 'cancel') {
    if (!verificationId || busy) return
    setBusy(true)
    setMessage('')
    try {
      await request(`/web-login/verifications/${encodeURIComponent(verificationId)}/${operation}`, 'POST', {}, undefined, 10_000)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  return <div className="system-event" data-verification-state={state}>
    <span className="system-event-mark" aria-hidden="true"><Activity size={14} /></span>
    <div className="system-event-body">
      <strong>{tr('run.webVerification')}</strong><span>{text}</span>
      {state === 'waiting' && verificationId && seconds > 0 && <div className="action-row">
        <button type="button" className="button compact" disabled={busy} onClick={() => void act('continue')}>{tr('run.webVerificationContinue')}</button>
        <button type="button" className="button compact" disabled={busy} onClick={() => void act('cancel')}>{tr('run.webVerificationCancel')}</button>
        {message && <span className="caption" role="status">{message}</span>}
      </div>}
    </div>
  </div>
}

function SystemEventRow({ frame }: { frame: Frame }) {
  const method = textOf(frame.data.method)
  const count = frame.occurrences && <span className="message-count" title={tr('run.occurrences', { count: frame.occurrences })}>x{frame.occurrences}</span>
  const approval = approvalDetail(frame)
  const sensitive = frame.title === 'sensitive_access' && frame.data
  const audit = frame.title === 'resource_access' && frame.data
  const locale = currentLocale().locale
  if (frame.title === 'project_history_access') {
    const { operation, decision, targetId, count: records, bytes } = frame.data
    const outcome = decision === 'allowed' ? tr('run.historyAllowed')
      : decision === 'partial' ? tr('run.historyLimited') : tr('run.historyDenied')
    return <div className="system-event">
      <span className="system-event-mark" aria-hidden="true"><Activity size={14} /></span>
      <div className="system-event-body"><strong>{tr('run.historyRead')}</strong>
        <span>{tr('run.historyResult', { operation: [textOf(operation), textOf(targetId)].filter(Boolean).join(' '),
          decision: outcome, count: Number(records).toLocaleString(locale), bytes: Number(bytes).toLocaleString(locale) })}</span>{count}
      </div>
    </div>
  }
  const summary = audit && [
    audit.basis === 'explicit' ? tr('run.readExplicit') : audit.basis === 'matched' ? tr('run.readMatched')
      : audit.basis === 'on-demand' ? tr('run.readRequested') : '',
    audit.cacheMiss === 'expired' ? tr('run.snapshotExpired') : audit.cacheMiss === 'changed' ? tr('run.snapshotChanged')
      : audit.cacheMiss === 'policy' ? tr('run.snapshotRestricted') : audit.cacheMiss === 'empty' ? tr('run.snapshotEmpty') : '',
    audit.storage === 'forbidden' && audit.cacheMiss !== 'policy' && tr('run.snapshotRestricted'),
    tr('run.readAudit', {
      method, source: audit.source === 'snapshot' ? tr('run.cachedPage') : audit.source === 'shared' ? tr('run.sharedPage') : tr('run.networkPage'),
      login: audit.loginAttempted ? tr('run.loginSubmitted') : tr('run.noLoginSubmitted'),
      result: audit.outcome === 'success' ? tr('run.readSuccess') : tr('run.readFailed'),
      page: Number(audit.page).toLocaleString(locale), elapsed: Number(audit.elapsedMs).toLocaleString(locale),
    }),
  ].filter(Boolean).join(' · ')
  return <div className="system-event" data-method={method || undefined}>
    <span className="system-event-mark" aria-hidden="true"><Activity size={14} /></span>
    <div className="system-event-body"><strong>{audit ? (audit.detail ? tr('run.detailRead') : tr('run.resourceRead')) : sensitive ? tr('run.accessDecision') : frame.title}</strong><span>{sensitive
      ? accessSummary(sensitive)
      : summary || approval?.detail || frame.text}</span>{count}
      {sensitive && <AccessFields data={sensitive} />}
      {!!approval?.fields.length && <dl className="system-event-fields">{approval.fields.map(({ label, value, code }) =>
        <div key={label}><dt>{label}</dt><dd className={code ? 'mono' : undefined}>{value}</dd></div>)}</dl>}
    </div>
  </div>
}

function systemLogSummaryText(frames: Frame[]) {
  if (frames[0]?.title === 'sensitive_access') {
    return [tr('run.accessDecision'), accessSummary(frames.at(-1)!.data)].join(' · ')
  }
  const summary = systemLogSummary(frames)
  const engine = summary.engine || 'Agent'
  const locale = currentLocale().locale
  const approvals = summary.approvals
    ? tr('run.autoApprovedCount', { count: summary.approvals.toLocaleString(locale) })
    : ''
  let text = ''
  if (summary.waiting) text = summary.engine ? tr('run.sessionWaiting', { engine: summary.engine }) : tr('run.sessionWaitingGeneric')
  else if (summary.outcome && summary.outcome !== '已响应') {
    text = summary.outcome === '超时' ? tr('run.sessionTimeout', { engine })
      : summary.outcome === '失败' ? tr('run.sessionFailed', { engine })
      : summary.outcome === '已取消' ? tr('run.sessionCancelled', { engine })
      : tr('run.sessionOutcome', { engine, outcome: summary.outcome })
  } else if (summary.outcome === '已响应' || summary.engine) {
    text = summary.engine ? tr('run.sessionConnected', { engine: summary.engine }) : tr('run.sessionConnectedGeneric')
    if (summary.elapsedMs !== undefined) text += ' · ' + tr('run.sessionElapsed', { seconds: (summary.elapsedMs / 1000).toFixed(2) })
    if (summary.historyUpdates !== undefined) text += ' · ' + tr('run.sessionReplayUpdates', { count: summary.historyUpdates.toLocaleString(locale) })
  }
  const parts = [summary.stage, text, approvals].filter(Boolean)
  return parts.length ? parts.join(' · ') : tr('run.sessionLog')
}

function SystemLogGroup({ view }: { view: Extract<SystemLogView, { kind: 'system-log' }> }) {
  const [open, setOpen] = useState(view.abnormal)
  useEffect(() => { if (view.abnormal) setOpen(true) }, [view.abnormal])
  return <details className={`system-log-group${view.abnormal ? ' is-abnormal' : ''}`} data-log-kind={view.logKind} open={open}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Activity size={14} aria-hidden="true" />
      <span>{systemLogSummaryText(view.frames)}</span>
      <FoldChevron />
    </summary>
    <div className="system-log-group-body">
      {view.frames.map(frame => <SystemEventRow key={frame.id} frame={frame} />)}
    </div>
  </details>
}

export function Transcript({ frames, expandSignal, activity, checkingTime, compact, input }: { frames: Frame[]; expandSignal?: ExpandSignal; activity?: RunActivity; checkingTime?: string; compact?: boolean; input?: TranscriptInput }) {
  const lastAgentId = frames.findLast(frame => frame.kind === 'agent_text' && !!frame.text)?.id
  const finalAgentId = activity ? undefined : lastAgentId
  const liveAgentId = activity ? lastAgentId : undefined
  const latestVerification = new Map<string, number>()
  frames.forEach((frame, index) => {
    if (frame.kind === 'system' && frame.title === 'web_login_verification') {
      const id = textOf(frame.data.id)
      if (id) latestVerification.set(id, index)
    }
  })
  const visibleFrames = frames.filter((frame, index) => {
    if (frame.kind !== 'system' || frame.title !== 'web_login_verification') return true
    const id = textOf(frame.data.id)
    return !id || latestVerification.get(id) === index
  })
  const views = groupSystemLogs(placeReplies(visibleFrames, liveAgentId))
  return <div className={compact ? 'transcript transcript--compact' : 'transcript'}>{input && <UserInputCard key={`${input.runId}:${input.text}`} input={input} />}{views.map(view => {
    if (view.kind === 'system-log') return <SystemLogGroup key={view.key} view={view} />
    const frame = view.frame
    const count = frame.occurrences && <span className="message-count" title={tr('run.occurrences', { count: frame.occurrences })}>x{frame.occurrences}</span>
    if (frame.kind === 'system' && frame.title === 'permission_denied') return <div key={frame.id} className="permission-denial" role="status">
      <strong>{tr('run.autoDenied')}</strong>{count}
      <div>{readable(frame.text ?? '')}</div>
    </div>
    if (frame.kind === 'cursor_plan' && frame.text) return <details className="event-item transcript-entry transcript-plan" key={frame.id}>
      <summary><ClipboardList size={14} /><strong>{tr('run.implementProposal')}</strong><span>{frame.title}</span>{count}<FoldChevron /></summary>
      <ProposalContent text={frame.text} />
    </details>
    if (frame.kind === 'agent_text') return frame.text && <div className="message-card" key={frame.segment ? `${frame.id}-${frame.segment}` : frame.id}>
      <span className="message-agent-icon" role="img" aria-label="Agent" title="Agent"><Bot size={14} aria-hidden="true" /></span>
      <TimelineReply frame={frame} final={frame.id === finalAgentId && frame.segment !== 'progress'}
        pending={frame.id === liveAgentId && frame.segment === 'reply'}
        live={frame.id === liveAgentId && frame.stream?.final === undefined} />{count}
    </div>
    if (frame.kind === 'agent_item') return <AgentItem key={frame.id} frame={frame} expandSignal={expandSignal} />
    if (frame.kind === 'system' && frame.title === 'web_login_verification') return <WebVerificationRow key={frame.id} frame={frame} />
    if (frame.kind === 'test_output') return <div className="output-card" key={frame.id}><span>{frame.title}</span><pre className="console">{readable(frame.text ?? '')}</pre></div>
    if (frame.kind === 'test_result') return <div className="system-event transcript-test-result" key={frame.id}>
      <span className="system-event-mark" aria-hidden="true"><FlaskConical size={14} /></span>
      <div className="system-event-body">
        <strong>{tr('run.testResults')}</strong>
        <span className={frame.data.code === 0 ? 'test-passed' : 'test-failed'}>{frame.data.code === 0 ? tr('labels.passed') : tr('labels.failed')}</span>
        <span>{tr('run.exitCode')} {String(frame.data.code ?? '—')}</span>{count}
      </div>
    </div>
    if (frame.kind === 'input') return <details className="event-item transcript-entry transcript-input" key={frame.id}>
      <summary><Send size={14} /><strong>{frame.title}</strong>{count}<FoldChevron /></summary><pre>{frame.text}</pre>
    </details>
    return <SystemEventRow key={frame.id} frame={frame} />
  })}
    {activity && <div className="transcript-activity" role="status"><ThreeBodyIcon />{checkingTime ? tr('run.permissionChecking', { time: checkingTime }) : activityLabels[activity]}</div>}
  </div>
}
