import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { executionStatusLabels } from '../i18n/labels.ts'
import { useEffect, useState } from 'react'
import { MemoryDialog, type MemorySource } from '../experiences/MemoryDialog.tsx'
import { MemoryReceipt } from '../experiences/MemoryReceipt.tsx'
import { BookmarkPlus, ChevronDown, ChevronUp, Crosshair, GitFork, MessageSquare } from 'lucide-react'

import type { Conversation, ConversationBranch, ConversationTurn } from '../../shared/contracts.ts'
import type { RememberResult } from '../../shared/project-experiences.ts'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import { dateTime, Empty, ErrorLine, message, Status } from '../components/ui.tsx'
import { read } from '../api.ts'
import { AgentResult, MessageText } from './Transcript.tsx'
import { turnTitle } from './log/turn-title.ts'

export function turnLink(turn: ConversationTurn, execution?: string) {
  return `#/runs/${encodeURIComponent(turn.runId)}?turn=${encodeURIComponent(turn.id)}${execution ? `&execution=${execution}` : ''}`
}

function recordsLink(id: string) {
  return `#/runs/${encodeURIComponent(id)}?records=1`
}

export function branchPath(conversation: Conversation, branch: ConversationBranch): ConversationTurn[] {
  if (branch.source?.kind !== 'fork') return branch.turns
  const parent = conversation.branches.find(item => item.id === branch.source?.branchId)
  if (!parent) return branch.turns
  const previous = branchPath(conversation, parent)
  const index = previous.findIndex(turn => turn.id === branch.source?.turnId)
  return index < 0 ? branch.turns : [...previous.slice(0, index + 1), ...branch.turns]
}

function BranchSelector({ conversation, branch }: { conversation: Conversation; branch: ConversationBranch }) {
  return <label className="conversation-branch-select"><GitFork size={15} /><span>{tr('run.viewBranches')}</span>
    <Select aria-label={tr('run.viewBranches')} value={branch.id} onChange={event => {
      const next = conversation.branches.find(item => item.id === event.target.value)
      if (next) window.location.hash = recordsLink(next.latestRunId)
    }}>{conversation.branches.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</Select>
  </label>
}

function TurnDetails({ turn, hasIteration, projectName, iterationName, runTitle, projectId, iterationId }: {
  turn: ConversationTurn; hasIteration: boolean; projectName?: string; iterationName?: string; runTitle?: string; projectId?: string; iterationId?: string
}) {
  const [source, setSource] = useState<MemorySource>()
  const [receipt, setReceipt] = useState<{ result: RememberResult; iteration: boolean }>()
  const [loaded, setLoaded] = useState<ConversationTurn>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const { id, runId, end, status, detailsPending } = turn
  useEffect(() => {
    if (!detailsPending) return
    const controller = new AbortController()
    read<ConversationTurn>(`/runs/${encodeURIComponent(runId)}/conversation-turn?turn=${encodeURIComponent(id)}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setLoaded(value) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [runId, id, end, status, detailsPending, retry])
  const detail = detailsPending ? loaded : turn
  const sourceMeta = {
    runId, turnId: id, hasIteration, title: runTitle,
    attempt: detail?.attempt, turn: detail?.seq,
  }
  function openSource(field: MemorySource['field'], text: string, supplement?: number) {
    setReceipt(undefined)
    setSource({ ...sourceMeta, field, text, supplement })
  }
  function rememberButton(key: 'input' | 'reply') {
    return detail?.[key]?.trim() && <button className="remember-message" type="button" title={tr('experiences.rememberThis')}
      aria-label={key === 'input' ? tr('run.rememberGoal') : tr('run.rememberResult')} onClick={() => openSource(key, detail[key]!)}>
      <BookmarkPlus size={14} aria-hidden="true" />{tr('experiences.rememberThis')} </button>
  }
  return <>
    {source && <MemoryDialog source={source} projectName={projectName} iterationName={iterationName} sourceProjectId={projectId} sourceIterationId={iterationId}
      close={() => setSource(undefined)} saved={result => {
        const iteration = result.entry.scope === 'iteration'
        setSource(undefined)
        setReceipt({ result, iteration })
      }} />}
    {receipt && <MemoryReceipt result={receipt.result} projectName={projectName}
      iterationName={receipt.iteration ? iterationName : undefined}
      sourceHref={`#/runs/${encodeURIComponent(runId)}?turn=${encodeURIComponent(id)}`} />}
    <section><div className="memory-heading"><h4>{tr('run.goal')}</h4>{rememberButton('input')}</div>{detail?.goalImages?.length
      ? <RichTextContent value={taskGoalValue({ id: runId, goal: detail.input, goalImages: detail.goalImages })} />
      : <MessageText text={detail?.input ?? turn.input} />}</section>
    {detail?.supplements?.map((text, index) => <section className="memory-supplement" key={index}>
      <div className="memory-heading"><h5>{tr('run.turnSupplement', { index: index + 1 })}</h5>
        {text.trim() && <button className="remember-message" type="button" title={tr('experiences.rememberThis')}
          aria-label={tr('experiences.rememberSupplement')} onClick={() => openSource('supplement', text, index)}>
          <BookmarkPlus size={14} aria-hidden="true" />{tr('experiences.rememberThis')} </button>}
      </div>
      <MessageText text={text} />
    </section>)}
    {detail?.reply && <section><div className="memory-heading"><h4>{tr('run.result')}</h4>{rememberButton('reply')}</div><AgentResult text={detail.reply} handoff={detail.handoff} /></section>}
    {error ? <><ErrorLine text={error} /><button type="button" className="button compact" onClick={() => { setError(''); setRetry(value => value + 1) }}>{tr('run.reloadTurn')}</button></>
      : !detail && <p className="caption" role="status">{tr('run.loadingTurn')}</p>}
  </>
}

export function ExecutionRecords({ conversation, branch, turns, activeTurnId, focus, hasIteration, projectName, iterationName, runTitle, projectId, iterationId }: {
  hasIteration: boolean; projectName?: string; iterationName?: string; runTitle?: string; projectId?: string; iterationId?: string
  conversation: Conversation; branch: ConversationBranch; turns: ConversationTurn[]; activeTurnId?: string; focus?: string
}) {
  const [expansion, setExpansion] = useState<{ activeTurnId?: string; overrides: Record<string, boolean> }>()
  const sourceBranch = conversation.branches.find(item => item.id === branch.source?.branchId)
  const sourcePath = sourceBranch ? branchPath(conversation, sourceBranch) : []
  const sourceIndex = sourcePath.findIndex(turn => turn.id === branch.source?.turnId)
  const sourceTurn = sourcePath[sourceIndex]
  const focused = turns.some(turn => turn.id === focus) ? focus : undefined
  useEffect(() => {
    setExpansion(current => current?.activeTurnId === activeTurnId ? current : undefined)
  }, [activeTurnId])
  useEffect(() => {
    if (focused) document.getElementById(`conversation-turn-${focused}`)?.scrollIntoView({ block: 'nearest' })
  }, [focused, branch.id])
  return <section className="execution-records" aria-label={tr('run.turns')}>
    {conversation.branches.length > 1 && <div className="conversation-branch-bar">
      <BranchSelector conversation={conversation} branch={branch} />
    </div>}
    <div className="execution-records-body">
      {branch.source && sourceBranch && <p className="conversation-origin">
        {branch.source.kind === 'fork' ? tr('run.created') : branch.source.kind === 'handoff' ? tr('run.continuedViaHandoffFrom') : tr('run.sourceRecord')}
        {' '}{sourceTurn ? <a href={turnLink(sourceTurn)}>{sourceBranch.title} {tr('run.turnNumber', { number: sourceIndex + 1 })}</a> : sourceBranch.title}
        {branch.source.kind === 'handoff' && ' ' + tr('run.separateSession')}
      </p>}
      {!turns.length && <Empty icon={MessageSquare} title={tr('run.noTurns')} />}
      {turns.map((turn, index) => {
        const active = turn.id === activeTurnId
        const expanded = (expansion?.activeTurnId === activeTurnId ? expansion?.overrides[turn.id] : undefined) ?? active
        const detailsId = `conversation-details-${turn.id}`
        const title = turnTitle(`${turn.legacy ? tr('run.earlierExecutions') : tr('run.turnNumber', { number: index + 1 })} · ${turn.input}`)
        const related = conversation.branches.filter(item => item.source?.turnId === turn.id)
        return <article key={turn.id} id={`conversation-turn-${turn.id}`} className="conversation-turn">
          <header className="conversation-turn-header">
            <div className="conversation-turn-heading">
              <h3><a className="conversation-turn-title" href={turnLink(turn)} title={title.original} aria-current={active ? 'true' : undefined}>
                {active && <Crosshair size={15} aria-hidden="true" />}
                <span>{title.parts.map(({ text, url }, index) => url
                  ? <span className="conversation-turn-url" key={index} title={url}>{text}</span> : text)}</span>
              </a></h3>
              <span className="caption">{[turn.stageName, dateTime(turn.at)].filter(Boolean).join(' · ')}</span>
              <Status status={turn.status} blocker={turn.resultBlocker} label={executionStatusLabels[turn.status]} />
            </div>
            <button type="button" className="conversation-turn-toggle" aria-expanded={expanded} aria-controls={detailsId}
              onClick={() => setExpansion(current => ({ activeTurnId, overrides: {
                ...(current?.activeTurnId === activeTurnId && current?.overrides), [turn.id]: !expanded,
              } }))}>
              {expanded ? tr('run.hideDetails') : tr('run.showDetails')}
              {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
          </header>
          <div id={detailsId} className="conversation-evidence" hidden={!expanded}>{expanded && <TurnDetails turn={turn} hasIteration={hasIteration} projectName={projectName} iterationName={iterationName} runTitle={runTitle} projectId={projectId} iterationId={iterationId} />}</div>
          {related.map(item => <a className="conversation-child" key={item.id} href={recordsLink(item.latestRunId)}>
            <GitFork size={15} />{item.source?.kind === 'fork' ? tr('run.branch') : tr('run.separateSessionLabel')} · {item.title}
          </a>)}
        </article>
      })}
    </div>
  </section>
}
