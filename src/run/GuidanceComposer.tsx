import { inputCaret } from '../rich-text/useInstructionPopover.ts'
import { useEffect, useId, useRef, useState } from 'react'
import { FileOutput, ListEnd, MessageSquarePlus, Play, Send } from 'lucide-react'
import { runFollowupMaxLength } from '../../shared/contracts.ts'
import type { InstructionChoice, QueuedRunFollowup, RunFollowupDelivery } from '../../shared/contracts.ts'
import { continuationLabels } from '../../shared/continuations.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { InstructionMenu } from '../rich-text/InstructionMenu.tsx'
import { InstructionPreview } from '../rich-text/InstructionPreview.tsx'
import { flattenInstructionGroups, instructionDeletion, instructionMenuGroups, slashQuery } from '../rich-text/instruction-menu.ts'
import { RunBorderRibbon } from './RunBorderRibbon.tsx'

export type GuidanceMode =
  | {
    kind: 'followup'
    currentUnavailable?: string
    nextAvailable: boolean
    waitingForGate: boolean
    running: boolean
    queuedFollowups?: QueuedRunFollowup[]
    onSend: (text: string, delivery: RunFollowupDelivery, onError: (error: string) => void) => Promise<boolean | string>
    onRevoke: (id: string, onError: (error: string) => void) => Promise<boolean>
  }
  | {
    kind: 'start'
    unavailable?: string
    onSend: (goal: RichTextValue, onError: (error: string) => void) => Promise<boolean | string>
  }
  | {
    kind: 'continue'
    canResume: boolean
    unavailable?: string
    onSend: (goal: RichTextValue, mode: 'resume' | 'handoff', onError: (error: string) => void) => Promise<boolean | string>
  }
  | {
    kind: 'idle'
    reason: string
  }

const emptyGoal = (): RichTextValue => ({ text: '', images: [] })

export function GuidanceComposer({ mode, disabled, submitting, onDraftChange, instructions, projectId }: {
  onDraftChange?: (dirty: boolean) => void
  mode: GuidanceMode
  disabled: boolean
  submitting: boolean
  instructions?: readonly InstructionChoice[]
  projectId?: string
}) {
  const [{ draft, goal, revoked }, setDrafts] = useState<{ draft: string; goal: RichTextValue; revoked: QueuedRunFollowup[] }>({
    draft: '', goal: emptyGoal(), revoked: [],
  })
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState('')
  const [cursor, setCursor] = useState(0)
  const [composing, setComposing] = useState(false)
  const [menuActive, setMenuActive] = useState(0)
  const [menuDismissed, setMenuDismissed] = useState<string | null>(null)
  const pendingCaret = useRef<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const tooltipId = useId()
  const rich = mode.kind === 'start' || mode.kind === 'continue'
  const text = (rich ? goal.text : draft).trim()
  const hasContent = rich ? !!text || !!goal.images.length : !!text
  useEffect(() => { onDraftChange?.(hasContent) }, [hasContent, onDraftChange])
  const canSubmit = !disabled && !submitting && hasContent
  const followup = mode.kind === 'followup' ? mode : undefined
  const followupSlash = !rich && !composing ? slashQuery(draft.slice(0, Math.min(cursor, draft.length))) : null
  const followupGroups = followupSlash ? instructionMenuGroups(instructions ?? [], followupSlash.query) : []
  const followupItems = flattenInstructionGroups(followupGroups)
  const followupMenuKey = followupSlash ? `${followupSlash.start}:${followupSlash.query}` : null
  const followupMenuOpen = !!followupSlash && followupItems.length > 0 && menuDismissed !== followupMenuKey
  const currentUnavailable = followup?.currentUnavailable
  const nextAvailable = followup?.nextAvailable ?? false
  const canSendCurrent = canSubmit && !!followup && !currentUnavailable
  const canSendNext = canSubmit && nextAvailable
  const primaryUnavailable = mode.kind === 'idle' ? mode.reason
    : mode.kind === 'start' || mode.kind === 'continue' ? mode.unavailable
    : undefined
  const canSendPrimary = canSubmit && !primaryUnavailable && (mode.kind === 'start' || mode.kind === 'continue')
  const canSendHandoff = canSendPrimary && mode.kind === 'continue' && mode.canResume
  const hint = mode.kind === 'start'
    ? (mode.unavailable ?? '补充目标后追加并开始任务')
    : mode.kind === 'continue'
      ? (mode.unavailable ?? (mode.canResume
        ? '说明这次要修改什么 · Ctrl+Enter 继续当前会话'
        : '说明这次要修改什么 · Ctrl+Enter 用交接开启新会话'))
      : mode.kind === 'idle'
        ? mode.reason
        : !currentUnavailable ? '引导当前执行，回车追加到当前轮'
          : nextAvailable ? '输入指令后可提交到下一轮' : '输入引导指令'
  const formLabel = mode.kind === 'start' ? '补充任务目标'
    : mode.kind === 'continue' ? '继续修改'
    : mode.kind === 'idle' ? '消息追加' : '引导当前执行'
  const actions = mode.kind === 'followup'
    ? [
      { value: 'next', label: '下一轮处理', Icon: ListEnd, enabled: canSendNext,
        detail: !nextAvailable ? 'Agent 开始或继续执行后可提交到下一轮' : followup?.waitingForGate ? '在当前阶段开启新一轮' : undefined },
      { value: 'current', label: '追加到当前会话', Icon: Send, enabled: canSendCurrent,
        detail: currentUnavailable ?? '回车追加到当前轮', shortcut: 'Enter' },
    ]
    : mode.kind === 'start'
      ? [{ value: 'primary', label: '追加并开始', Icon: Play, enabled: canSendPrimary,
        detail: mode.unavailable ?? 'Ctrl+Enter 把内容追加到任务目标并开始', shortcut: 'Control+Enter' }]
      : mode.kind === 'continue'
        ? [
          ...(mode.canResume ? [{ value: 'handoff', label: continuationLabels.handoff, Icon: FileOutput, enabled: canSendHandoff,
            detail: mode.unavailable ?? 'Ctrl+Shift+Enter 用交接摘要开启新会话', shortcut: 'Control+Shift+Enter' }] : []),
          { value: 'primary', label: mode.canResume ? continuationLabels.resume : continuationLabels.handoff,
            Icon: mode.canResume ? MessageSquarePlus : FileOutput, enabled: canSendPrimary,
            detail: mode.unavailable ?? (mode.canResume ? 'Ctrl+Enter 继续当前会话' : 'Ctrl+Enter 用交接摘要开启新会话'),
            shortcut: 'Control+Enter' },
        ]
        : [{ value: 'primary', label: '发送', Icon: Send, enabled: false, detail: mode.reason }]

  useEffect(() => {
    if (rich || !input.current || submitting) return
    input.current.setCustomValidity(error)
    if (error) input.current.reportValidity()
  }, [error, rich, submitting])

  useEffect(() => { setMenuActive(0) }, [followupSlash?.query, followupSlash?.start])

  useEffect(() => {
    if (pendingCaret.current === null || !input.current) return
    const caret = pendingCaret.current
    pendingCaret.current = null
    input.current.focus()
    input.current.setSelectionRange(caret, caret)
    setCursor(caret)
  }, [draft])

  function clearComposer() {
    setCursor(0)
    setMenuDismissed(null)
    setDrafts(current => ({ ...current, draft: '', goal: emptyGoal() }))
  }

  function removeInstruction(start: number, to: number) {
    pendingCaret.current = start
    setDrafts(current => ({ ...current, draft: draft.slice(0, start) + draft.slice(to) }))
    setMenuDismissed(null)
    setError('')
    setReceipt('')
  }

  function chooseFollowupInstruction(item: InstructionChoice) {
    if (!followupSlash) return
    const inserted = `/${item.name} `
    const next = draft.slice(0, followupSlash.start) + inserted + draft.slice(followupSlash.end)
    pendingCaret.current = followupSlash.start + inserted.length
    setDrafts(current => ({ ...current, draft: next }))
    setMenuDismissed(null)
    setMenuActive(0)
    setError('')
    setReceipt('')
  }

  async function sendRich(delivery: 'primary' | 'handoff') {
    if (mode.kind === 'start') {
      if (!canSendPrimary) return
      const result = await mode.onSend(goal, setError)
      if (result) {
        clearComposer()
        setReceipt(typeof result === 'string' ? result : '已追加并开始')
      }
      return
    }
    if (mode.kind !== 'continue') return
    const continuation: 'resume' | 'handoff' = delivery === 'handoff' ? 'handoff' : mode.canResume ? 'resume' : 'handoff'
    const allowed = continuation === 'handoff' && mode.canResume ? canSendHandoff : canSendPrimary
    if (!allowed) return
    const result = await mode.onSend(goal, continuation, setError)
    if (result) {
      clearComposer()
      setReceipt(typeof result === 'string' ? result : '已继续会话')
    }
  }

  return <>
    {followup && (!!followup.queuedFollowups?.length || !!revoked.length) && <section className="run-followup-queue" aria-label="下一轮消息">
      {followup.queuedFollowups?.map(item => <div className="run-followup-row" key={item.id}>
        <span>等待下一轮</span><p>{item.text}</p>
        <button className="button compact plain" type="button" disabled={disabled} onClick={async () => {
          setError('')
          if (!await followup.onRevoke(item.id, setError)) return
          setDrafts(current => current.draft.trim()
            ? { ...current, revoked: [...current.revoked, item] }
            : { ...current, draft: item.text })
          setReceipt('已撤销下一轮消息')
        }}>撤销</button>
      </div>)}
      {revoked.map(item => <div className="run-followup-row" key={item.id}>
        <span>已撤销</span><p>{item.text}</p>
        <button className="button compact plain" type="button" disabled={submitting} onClick={() => {
          setDrafts(current => {
            const remaining = current.revoked.filter(saved => saved.id !== item.id)
            if (current.draft.trim()) remaining.push({ ...item, text: current.draft })
            return { ...current, draft: item.text, revoked: remaining }
          })
          setError('')
          input.current?.focus()
        }}>恢复为草稿</button>
      </div>)}
    </section>}
    <form className={`run-guidance${rich ? ' run-guidance--rich' : ''}`} aria-label={formLabel}
      style={{ gridTemplateColumns: `minmax(0, 1fr)${' auto'.repeat(actions.length)}` }}
      noValidate onSubmit={async event => {
        event.preventDefault()
        const submitter = (event.nativeEvent as SubmitEvent).submitter
        const value = submitter instanceof HTMLButtonElement ? submitter.value : 'current'
        setError('')
        setReceipt('')
        if (mode.kind === 'followup') {
          const delivery = value === 'next' ? 'next' : 'current'
          if (!(delivery === 'next' ? canSendNext : canSendCurrent)) return
          const result = await mode.onSend(text, delivery, setError)
          if (result) {
            clearComposer()
            setReceipt(typeof result === 'string' ? result : delivery === 'current' ? '已追加到当前轮' : '已提交到下一轮')
          }
          return
        }
        if (mode.kind === 'idle') return
        await sendRich(value === 'handoff' ? 'handoff' : 'primary')
      }}>
      {followup?.running && <RunBorderRibbon />}
      {rich ? <RichTextInput compact hideHint label={formLabel} placeholder={receipt || hint} value={goal}
        instructions={instructions} projectId={projectId}
        onChange={value => {
          setDrafts(current => ({ ...current, goal: value }))
          setError('')
          setReceipt('')
        }}
        onModEnter={() => {
          if (!canSendPrimary || submitting) return
          setError('')
          setReceipt('')
          void sendRich('primary')
        }}
        onModShiftEnter={() => {
          if (mode.kind !== 'continue' || !mode.canResume || !canSendHandoff || submitting) return
          setError('')
          setReceipt('')
          void sendRich('handoff')
        }} />
        : <div className="instruction-input-shell" data-instruction-menu-open={followupMenuOpen ? 'true' : undefined}>
          <input ref={input} type="text" aria-label={formLabel} aria-invalid={!!error} aria-busy={submitting}
            autoComplete="off" enterKeyHint="send" maxLength={runFollowupMaxLength} readOnly={submitting || mode.kind === 'idle'} value={draft}
            placeholder={receipt || hint} title={error || (draft ? undefined : receipt || hint)}
            onBlur={() => setMenuDismissed(followupMenuKey)}
            onSelect={event => setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={event => {
              setComposing(false)
              setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)
              setMenuDismissed(null)
            }}
            onChange={event => {
              const value = event.target.value
              setCursor(event.target.selectionStart ?? value.length)
              setMenuDismissed(null)
              setDrafts(current => ({ ...current, draft: value }))
              setError('')
              setReceipt('')
            }} onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              const field = event.currentTarget
              if (!field.readOnly && field.selectionStart === field.selectionEnd) {
                const range = instructionDeletion(draft, field.selectionStart ?? 0, event.nativeEvent, instructions ?? [], projectId)
                if (range) {
                  event.preventDefault()
                  removeInstruction(range.start, range.to)
                  return
                }
              }
              if (followupMenuOpen) {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setMenuDismissed(followupMenuKey)
                  return
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  setMenuActive(index => (index + step + followupItems.length) % followupItems.length)
                  return
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  event.preventDefault()
                  const item = followupItems[Math.max(0, Math.min(menuActive, followupItems.length - 1))]
                  if (item) chooseFollowupInstruction(item)
                  return
                }
              }
              if (event.key !== 'Enter') return
              event.preventDefault()
              if (event.repeat) return
              if (mode.kind === 'followup') {
                if (canSendCurrent) event.currentTarget.form?.requestSubmit()
                return
              }
            }} />
          {followupMenuOpen && <InstructionMenu anchor={() => input.current ? inputCaret(input.current) : undefined} groups={followupGroups} activeIndex={menuActive}
            onSelect={chooseFollowupInstruction} onHover={setMenuActive} />}
        </div>}
      {actions.map(({ value, label, Icon, enabled, detail, shortcut }) => <span className="run-guidance-control" key={value}>
        <button type="submit" value={value} className="run-guidance-action" disabled={!enabled} aria-label={label}
          aria-describedby={`${tooltipId}-${value}`} aria-keyshortcuts={shortcut}><Icon size={17} aria-hidden="true" /></button>
        <span id={`${tooltipId}-${value}`} className="run-guidance-tooltip" role="tooltip">
          {label}{detail && <small>{detail}</small>}
        </span>
      </span>)}
      {!rich && instructions !== undefined && <InstructionPreview host={input} className="run-guidance-preview" text={draft}
        instructions={instructions} projectId={projectId} />}
    </form>
    {rich && error && <p className="caption run-guidance-error" role="alert">{error}</p>}
  </>
}
