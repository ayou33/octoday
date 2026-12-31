import { createContext, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { attentionHash } from '../routes.ts'
import type { AttentionFilters } from '../routes.ts'
import { tr } from '../i18n/index.ts'

export const BeginAttention = createContext<(items: TaskAttention[]) => void>(() => {})

type Visit = { directory: string; scope: string; top: number; order: { id: string; href: string }[] }

export function useAttentionNavigation(directory: string, filters: AttentionFilters | undefined, runId: string,
  items: TaskAttention[] | undefined, viewport: RefObject<HTMLElement | null>) {
  const [visit, setVisit] = useState<Visit>()
  const scope = filters && attentionHash(filters)
  const active = visit?.directory === directory && visit.scope === scope ? visit : undefined
  useLayoutEffect(() => {
    if (!active) {
      if (visit) setVisit(undefined)
      return
    }
    if (!runId) viewport.current?.scrollTo(0, active.top)
  }, [active, visit, runId, viewport])

  function begin(rows: TaskAttention[]) {
    if (!scope || !filters || filters.resolved) return
    setVisit({ directory, scope, top: viewport.current?.scrollTop ?? 0,
      order: rows.map(item => ({ id: item.id, href: attentionHash(filters, taskAttentionPath(item)) })) })
  }

  if (!scope || !runId) return { begin }
  const order = active?.order ?? []
  const index = order.findIndex(row => row.href === window.location.hash)
  const live = new Map(items?.map(item => [item.id, item]))
  const remaining = index >= 0 ? order.filter(row => live.has(row.id)) : []
  const current = index >= 0 && live.has(order[index].id)
  const next = index >= 0 && (order.slice(index + 1).find(row => live.has(row.id)) ?? (!current && remaining[0]))
  return { begin, navigation: <nav className="attention-return" aria-label={tr('workspace.inbox')}>
    <a className="button compact" href={scope}>{tr('workspace.backToInbox')}</a>
    {index >= 0 && items && <>
      <small className="caption" role="status">{current
        ? tr('tasks.inboxPosition', { position: index + 1, total: order.length })
        : remaining.length ? tr('tasks.inboxRemaining', { count: remaining.length }) : tr('tasks.inboxComplete')}</small>
      {next && <a className="button compact" href={attentionHash(filters, taskAttentionPath(live.get(next.id)!))}>{tr('tasks.inboxNext')}</a>}
    </>}
  </nav> }
}
