import { createContext, useState } from 'react'
import { Activity, ChevronRight } from 'lucide-react'
import type { ExecutionReview } from '../../shared/execution-efficiency.ts'
import { Dialog } from '../components/ui.tsx'
import { currentLocale, tr } from '../i18n/index.ts'
import { pageHash } from '../routes.ts'

export const ReviewContext = createContext<{ current?: string; selected?: string; clear?: () => void; refresh: () => void }>({ refresh: () => {} })

export function ReviewNotice({ items, onSelect }: {
  items: ExecutionReview[]; onSelect: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const label = tr('run.reviewNotice', { count: items.length.toLocaleString(currentLocale().locale) })
  const count = items.length
  return <>
    <button className="button compact topbar-inbox review-notice" type="button" title={label} aria-label={label}
      onClick={() => setOpen(true)}>
      <Activity size={15} aria-hidden="true" /><span className="review-notice-label">{tr('run.reviewTasks')}</span>
      <span className={`topbar-badge topbar-badge--alert${count > 99 ? ' topbar-badge--overflow' : ''}`} aria-hidden="true">{count > 99 ? '99+' : count}</span>
    </button>
    {open && <Dialog title={label} onClose={() => setOpen(false)}>
      <div className="dialog-body stack">
        <p className="caption">{tr('run.reviewOpen')}</p>
        <div className="review-task-list">
          {items.map(item => <a key={item.reviewId} href={pageHash('runs', item.id)} className="review-task-item"
            onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
              onSelect(item.reviewId)
              setOpen(false)
            }}><span className="review-task-title">{item.title}</span><ChevronRight size={15} aria-hidden="true" /></a>)}
        </div>
      </div>
    </Dialog>}
  </>
}
