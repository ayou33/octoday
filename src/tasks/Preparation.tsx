import { useState } from 'react'
import type { reviewSuggestions } from '../../shared/review-suggestions.ts'
import { Check, DisclosureSummary } from '../components/ui.tsx'
import { tr } from '../i18n/index.ts'
import { goalChanges, preparationHints } from './task-preparation.ts'
import type { Preparation } from './task-preparation.ts'

const targets = {
  analysis: ['tasks.prepAnalysis', '.composer-readonly'],
  write: ['tasks.prepWrite', '.composer-readonly'],
  test: ['tasks.prepTest', '.execution-settings'],
  history: ['tasks.prepHistory', '.history-reference'],
  resource: ['tasks.prepResource', '.task-context-summary'],
  reference: ['tasks.prepReference', '.task-checklist'],
  protect: ['tasks.prepProtect', '.task-checklist'],
} as const

export function preparationNotes(input: Preparation) {
  return preparationHints(input).map(hint => {
    const selector = targets[hint][1]
    return <div key={hint} className="action-row">
      <span className="caption">{hint === 'resource' ? tr('tasks.prepResource', { name: input.excludedName ?? '' }) : tr(targets[hint][0])}</span>
      <button type="button" className="button compact" onClick={event => {
        const area = event.currentTarget.form?.querySelector(selector)
        if (area instanceof HTMLDetailsElement) area.open = true
        area?.querySelector<HTMLElement>('summary, input:not(:disabled)')?.focus({ preventScroll: true })
        area?.scrollIntoView({ block: 'nearest' })
      }}>{tr('tasks.prepView')}</button>
    </div>
  })
}

export function GoalComparison({ original, goal }: { original: string; goal: string }) {
  const [open, setOpen] = useState(false)
  const change = open && goalChanges(original, goal)
  return <details className="event-item" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('tasks.goalCompare')}</DisclosureSummary>
    {change && <div className="goal-comparison">{change.removed || change.added ? <>
      {change.before}{change.removed && <del aria-label={tr('tasks.goalRemoved')}>{change.removed}</del>}
      {change.added && <ins aria-label={tr('tasks.goalAdded')}>{change.added}</ins>}{change.after}
    </> : tr('tasks.goalSame')}</div>}
  </details>
}

export function ChecklistDraft({ suggestions, space, adopt }: {
  suggestions: ReturnType<typeof reviewSuggestions>; space: number; adopt: (texts: string[]) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const active = suggestions.map(row => row.text).filter(text => selected.includes(text)).slice(0, space)
  function add(texts: string[]) {
    setSelected(active.filter(value => !texts.includes(value)))
    adopt(texts)
  }
  return <div className="stack">
    <p className="caption">{tr('tasks.checklistSuggestionHint')}</p>
    {(['原文', '建议'] as const).map(source => {
      const rows = suggestions.filter(row => row.source === source)
      return rows.length > 0 && <div key={source} className="stack">
        <strong>{source === '原文' ? tr('tasks.prepOriginal') : tr('tasks.prepSuggested')}</strong>
        {rows.map(({ text }) => <div className="action-row checklist-candidate" key={text}>
          <Check checked={active.includes(text)} disabled={!active.includes(text) && active.length >= space}
            onChange={checked => setSelected(checked ? [...active, text] : active.filter(row => row !== text))}>{text}</Check>
          <button type="button" className="button compact" aria-label={tr('tasks.acceptItem') + ' ' + text}
            onClick={() => add([text])}>{tr('tasks.accept')}</button>
        </div>)}
      </div>
    })}
    <div className="action-row"><button type="button" className="button compact" disabled={!active.length}
      onClick={() => add(active)}>{tr('tasks.prepAdopt', { count: active.length })}</button></div>
  </div>
}
