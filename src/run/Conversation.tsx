import { tr } from '../i18n/index.ts'
import { executionStatusLabels } from '../i18n/labels.ts'
import { useEffect, useState } from 'react'
import { MemoryDialog } from '../experiences/MemoryDialog.tsx'
import { BookmarkPlus, ChevronDown, ChevronUp, Crosshair, GitFork, MessageSquare } from 'lucide-react'

import type { Conversation, ConversationBranch, ConversationTurn } from '../../shared/contracts.ts'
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
    <select aria-label={tr('run.viewBranches')} value={branch.id} onChange={event => {
      const next = conversation.branches.find(item => item.id === event.target.value)
      if (next) window.location.hash = recordsLink(next.latestRunId)
    }}>{conversation.branches.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
  </label>
}

function TurnDetails({ turn, hasIteration }: { turn: ConversationTurn; hasIteration: boolean }) {
  const [field, setField] = useState<'input' | 'reply'>()
  const [notice, setNotice] = useState('')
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
  function rememberButton(key: 'input' | 'reply') {
    return detail?.[key]?.trim() && <button className="remember-message" type="button" title={tr('experiences.rememberThis')}
      aria-label={key === 'input' ? tr('run.rememberGoal') : tr('run.rememberResult')} onClick={() => { setNotice(''); setField(key) }}>
      <BookmarkPlus size={14} aria-hidden="true" />{tr('experiences.rememberThis')} </button>
  }
  return <>
    {field && detail?.[field] && <MemoryDialog source={{ runId, turnId: id, field, text: detail[field], hasIteration }}
      close={() => setField(undefined)} saved={status => {
        setField(undefined); setNotice(status === 'pending' ? tr('run.savedToMemoryForReview') : tr('run.savedManageThisInMemory'))
      }} />}
    {notice && <p role="status" className="caption">{notice}</p>}
    <section><div className="memory-heading"><h4>{tr('run.goal')}</h4>{rememberButton('input')}</div>{detail?.goalImages?.length
      ? <RichTextContent value={taskGoalValue({ id: runId, goal: detail.input, goalImages: detail.goalImages })} />
      : <MessageText text={detail?.input ?? turn.input} />}</section>
    {detail?.reply && <section><div className="memory-heading"><h4>{tr('run.result')}</h4>{rememberButton('reply')}</div><AgentResult text={detail.reply} handoff={detail.handoff} /></section>}
    {error ? <><ErrorLine text={error} /><button type="button" className="button compact" onClick={() => { setError(''); setRetry(value => value + 1) }}>{tr('run.reloadTurn')}</button></>
      : !detail && <p className="caption" role="status">{tr('run.loadingTurn')}</p>}
  </>
}

export function ExecutionRecords({ conversation, branch, turns, activeTurnId, focus, hasIteration }: {
  hasIteration: boolean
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
          <div id={detailsId} className="conversation-evidence" hidden={!expanded}>{expanded && <TurnDetails turn={turn} hasIteration={hasIteration} />}</div>
          {related.map(item => <a className="conversation-child" key={item.id} href={recordsLink(item.latestRunId)}>
            <GitFork size={15} />{item.source?.kind === 'fork' ? tr('run.branch') : tr('run.separateSessionLabel')} · {item.title}
          </a>)}
        </article>
      })}
    </div>
  </section>
}
