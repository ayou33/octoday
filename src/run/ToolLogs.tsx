import { tr } from '../i18n/index.ts'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Search, Terminal } from 'lucide-react'
import { Empty } from '../components/ui.tsx'
import { details, textOf } from './log/run-text.ts'
import type { Frame } from './log/run-text.ts'
import { Transcript } from './Transcript.tsx'
import type { ExpandSignal } from './Transcript.tsx'

type ToolCategory = 'all' | 'tool' | 'thought' | 'output'

const categoryLabels: Record<ToolCategory, string> = {
  get all() { return tr('run.all') },
  get tool() { return tr('run.toolsAndChanges') },
  get thought() { return tr('run.reasoningAndPlans') },
  get output() { return tr('run.commandOutput') },
}

const thoughtTypes = new Set(['agent_thought_chunk', 'reasoning', 'plan', 'turn/plan/updated', 'cursor/update_todos'])

function frameCategory(frame: Frame): Exclude<ToolCategory, 'all'> {
  if (frame.kind === 'test_output') return 'output'
  const data = details(frame.data)
  const subtype = textOf(data.type ?? data.sessionUpdate) || frame.title
  return thoughtTypes.has(subtype) ? 'thought' : 'tool'
}

export function ToolLogs({ frames, viewSwitch }: { frames: Frame[]; viewSwitch?: ReactNode }) {
  const [category, setCategory] = useState<ToolCategory>('all')
  const [query, setQuery] = useState('')
  const [expandSignal, setExpandSignal] = useState<ExpandSignal>({ version: 0, open: false })

  const counts = useMemo(() => {
    const result = { all: frames.length, tool: 0, thought: 0, output: 0 }
    for (const frame of frames) result[frameCategory(frame)]++
    return result
  }, [frames])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return frames.filter(frame => {
      if (category !== 'all' && frameCategory(frame) !== category) return false
      if (!keyword) return true
      const haystack = `${frame.title} ${frame.text ?? ''} ${JSON.stringify(frame.data)}`.toLowerCase()
      return haystack.includes(keyword)
    })
  }, [frames, category, query])

  const expandableCount = filtered.filter(frame => frame.kind === 'agent_item').length
  const nextExpand = expandSignal.version > 0 ? !expandSignal.open : true

  return <div className="log-view">
    <div className="log-toolbar">
      {viewSwitch}
      {!!frames.length && <>
        <div className="history-switch" role="group" aria-label={tr('run.toolCategories')}>
          {(['all', 'tool', 'thought', 'output'] as const).map(key => {
            if (key !== 'all' && counts[key] === 0) return null
            return <button type="button" className="button" key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>
              {categoryLabels[key]} ({counts[key]})
            </button>
          })}
        </div>
        <label className="search log-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={query} placeholder={tr('run.filterToolsCommandsOrPaths')} onChange={event => setQuery(event.target.value)} />
        </label>
        {expandableCount > 1 && <div className="log-toolbar-actions">
          <button type="button" className="button compact"
            onClick={() => setExpandSignal(prev => ({ version: prev.version + 1, open: nextExpand }))}>
            {nextExpand ? tr('run.expandAll') : tr('run.collapseAll')}
          </button>
        </div>}
      </>}
    </div>
    {!frames.length
      ? <Empty icon={Terminal} title={tr('run.noToolLogs')} />
      : filtered.length
        ? <Transcript frames={filtered} expandSignal={expandSignal} />
        : <Empty icon={Terminal} title={tr('run.noMatchingLogs')}>{tr('run.tryAnotherCategoryOrClearThe')}</Empty>}
  </div>
}
