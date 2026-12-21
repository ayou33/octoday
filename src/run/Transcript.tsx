import { currentLocale, tr } from '../i18n/index.ts'
import { proposalBody } from '../../shared/proposal.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { useEffect, useRef, useState } from 'react'
import { Activity, Bot, Brain, ChevronRight, ClipboardList, Download, FlaskConical, Send, Terminal, User } from 'lucide-react'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import type { InlineImage } from '../../shared/goal-images.ts'
import { downloadText, snippetName } from './download-text.ts'
import { fencedCodeFromNode } from './markdown-code.ts'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitHandoff } from '../../shared/continuations.ts'
import type { Handoff } from '../../shared/continuations.ts'
import { details, progressParts, readable, textOf } from './log/run-text.ts'
import type { Frame, RecordData } from './log/run-text.ts'
import type { RunActivity } from './log/run-log.ts'
import { ThreeBodyIcon } from './ThreeBodyIcon.tsx'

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
  const label = itemLabels[type] || type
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
    || content
    || [textOf(rawOutput.stdout), textOf(rawOutput.stderr)].filter(Boolean).join('\n')
    || errorText

  const hasStructured = Boolean(thoughtText || planItems.length || fileChanges.length || output)

  return <details className={isThought ? 'event-item event-thought' : 'event-item'} ref={ref}>
    <summary>
      {isThought ? <Brain size={16} /> : <Terminal size={16} />}
      <strong>{label}</strong>
      {summaryName && (isThought
        ? <span className="ellipsis event-summary-text">{summaryName}</span>
        : <code className="ellipsis">{summaryName}</code>)}
      {statusInfo && <span className={`chip${statusInfo.tone ? ` ${statusInfo.tone}` : ''}`}>{statusInfo.label}</span>}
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
      ? <details className="event-raw-toggle"><summary>{tr('run.rawPayload')}</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
      : <pre>{JSON.stringify(data, null, 2)}</pre>}
  </details>
}

function DownloadButton({ filename, text, label }: { filename: string; text: string; label?: string }) {
  const title = `${tr('components.downloads')} ${filename}`
  return <button type="button" className="result-download" title={title} aria-label={label ?? title}
    onClick={() => downloadText(filename, text)}>
    <Download size={13} aria-hidden="true" />{label}
  </button>
}

function ReplyActions({ filename, text, progress }: { filename: string; text: string; progress?: boolean }) {
  const [failed, setFailed] = useState(false)
  return <>
    <div className="action-row result-actions">
      <DownloadButton filename={filename} text={text} label={progress ? tr('run.downloadProgress') : tr('run.downloadReply')} />
      <CopyButton text={text} label={progress ? tr('run.copyProgress') : tr('run.copyReply')} title={progress ? tr('run.copyProgress') : tr('run.copyReply')} className="result-download"
        onStart={() => setFailed(false)} onError={() => setFailed(true)} />
    </div>
    {failed && <span role="alert">{tr('run.replyClipboardFailure')}</span>}
  </>
}

function SnippetActions({ language, text }: { language: string; text: string }) {
  return <span className="result-snippet-actions">
    <DownloadButton filename={snippetName(language)} text={text} />
    <CopyButton text={text} label={tr('run.copyCode')} title={tr('run.copyCode')} className="result-download"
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
    a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
    table: ({ node: _node, ...props }) => <div className="markdown-table"><table {...props} /></div>,
  }}>{text}</Markdown>
    {filename && <ReplyActions filename={filename} text={text} />}
  </div>
}

export function HandoffSummary({ handoff }: { handoff: Handoff }) {
  return <details className="event-item"><summary>{tr('run.handoff')}</summary>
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

export function AgentResult({ text, handoff }: { text: string; handoff?: Handoff }) {
  const output = splitHandoff(readable(text))
  const summary = handoff ?? output.handoff
  const proposal = proposalBody(output.text)
  return <div className="agent-result">
    {proposal ? <section className="proposal-card"><strong>{tr('run.implementProposal')}</strong><ProposalContent text={proposal} /></section>
      : output.text && <MessageText text={output.text} filename={tr('run.replyMd')} />}
    {summary && <HandoffSummary handoff={summary} />}
  </div>
}

const activityLabels: Record<RunActivity, string> = { get thinking() { return tr('run.thinking') }, get output() { return tr('run.writing') }, get executing() { return tr('run.executing') } }

export type TranscriptInput = { text: string; runId: string; goalImages?: InlineImage[] }

function UserInputCard({ input }: { input: TranscriptInput }) {
  return <div className="message-card message-card--user">
    <span className="message-user-icon" aria-hidden="true"><User size={14} /></span>
    <div className="user-input">
      <strong className="user-input-label">{tr('run.userInput')}</strong>
      {input.goalImages?.length
        ? <RichTextContent value={taskGoalValue({ id: input.runId, goal: input.text, goalImages: input.goalImages })} />
        : <MessageText text={input.text} />}
    </div>
  </div>
}

function TimelineReply({ frame }: { frame: Frame }) {
  const [expanded, setExpanded] = useState(false)
  const parts = progressParts(frame)
  if (!parts) return <AgentResult text={frame.text ?? ''} />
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
    <div className="agent-progress">
      {hidden > 0 && <button type="button" className="agent-progress-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={13} aria-hidden="true" />
        {expanded ? tr('run.collapseProgress') : tr('run.earlierProgress', { count: hidden.toLocaleString(locale) })}
      </button>}
      {visibleRows.map((row, index) => {
        const minute = minuteOf(row.at)
        const repeated = index > 0 && minute !== undefined && minute === minuteOf(visibleRows[index - 1].at)
        return <div className="agent-progress-row" key={row.offset}>
          <time dateTime={row.at}>{minute === undefined ? '' : repeated ? <span className="agent-progress-dot" aria-hidden="true" /> : clock.format(new Date(row.at))}</time>
          <MessageText text={readable(row.text)} snippetDownloads />
        </div>
      })}
      <ReplyActions progress filename="progress.md" text={progress} />
    </div>
    {reply && <AgentResult text={reply} />}
  </div>
}

export function Transcript({ frames, expandSignal, activity, compact, input }: { frames: Frame[]; expandSignal?: ExpandSignal; activity?: RunActivity; compact?: boolean; input?: TranscriptInput }) {
  return <div className={compact ? 'transcript transcript--compact' : 'transcript'}>{input && <UserInputCard input={input} />}{frames.map(frame => {
    const count = frame.occurrences && <span className="message-count" title={tr('run.occurrences', { count: frame.occurrences })}>x{frame.occurrences}</span>
    if (frame.kind === 'cursor_plan' && frame.text) return <details className="event-item transcript-entry transcript-plan" key={frame.id}>
      <summary><ClipboardList size={14} /><strong>{tr('run.implementProposal')}</strong><span>{frame.title}</span>{count}</summary>
      <ProposalContent text={frame.text} />
    </details>
    if (frame.kind === 'agent_text') return frame.text && <div className="message-card" key={frame.id}>
      <span className="message-agent-icon" role="img" aria-label="Agent" title="Agent"><Bot size={14} aria-hidden="true" /></span>
      <TimelineReply frame={frame} />{count}
    </div>
    if (frame.kind === 'agent_item') return <AgentItem key={frame.id} frame={frame} expandSignal={expandSignal} />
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
      <summary><Send size={14} /><strong>{frame.title}</strong>{count}</summary><pre>{frame.text}</pre>
    </details>
    const method = textOf(frame.data.method)
    return <div className="system-event" data-method={method || undefined} key={frame.id}>
      <span className="system-event-mark" aria-hidden="true"><Activity size={14} /></span>
      <div className="system-event-body"><strong>{frame.title}</strong><span>{frame.text}</span>{count}</div>
    </div>
  })}
    {activity && <div className="transcript-activity" role="status"><ThreeBodyIcon />{activityLabels[activity]}</div>}
  </div>
}
