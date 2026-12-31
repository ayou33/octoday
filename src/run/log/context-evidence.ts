import type { MaterialAccess } from '../../../shared/task-quality.ts'
import type { PromptContextItem } from '../../../shared/prompt-context.ts'

export const contextFilters = {
  all: 'run.contextAll', sent: 'run.contextBody', read: 'run.contextRead',
  reference: 'run.contextLinkOnly', unread: 'run.contextNoRead', issues: 'run.contextIssue',
} as const
export type ContextFilter = keyof typeof contextFilters

export function contextEvidence(item: PromptContextItem | undefined, records?: MaterialAccess[]) {
  const resource = item?.id.startsWith('resource:') && item.status !== 'excluded' && item.status !== 'removed'
  const read = !!records?.some(row => row.body > 0)
  const reference = !read && !!records?.some(row => row.reference > 0)
  const error = !!records?.some(row => row.failed > 0)
  const flags = {
    all: true, sent: item?.status === 'included' || item?.status === 'excerpt', read, reference,
    unread: !!resource && !read,
    issues: error || !item || item.status === 'unavailable' || item.status === 'removed' || !!item.conflict,
  }
  const receipt = !resource ? undefined : !records ? 'run.contextNoRecords'
    : read ? 'run.contextRead' : reference ? 'run.contextLinkOnly' : 'run.contextNoRead'
  return { flags, receipt, error } as const
}
