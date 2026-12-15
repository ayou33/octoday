import { z } from 'zod'
import { draftSettingsSchema as settings } from '../../shared/schemas.ts'

export const draftSchema = z.object({
  savedAt: z.iso.datetime().optional().catch(undefined),
  text: z.string(), settings: settings.optional(), type: z.string().optional(), customType: z.string().optional(),
  reviewItems: z.array(z.object({ id: z.uuid(), resourceId: z.string().min(1).max(100).optional(), text: z.string() })).optional(),
})
export type TaskDraft = z.infer<typeof draftSchema>
export type StoredDraft = { key: string; value: TaskDraft }

export function draftPreview(value: TaskDraft) {
  const title = value.settings?.title?.trim()
  const goal = value.text.trim().replace(/\s+/g, ' ')
  if (title && goal) return `${title} · ${goal}`
  if (title || goal) return title || goal
  const fallback = value.settings?.brief?.trim()
    || value.reviewItems?.find(item => item.text.trim())?.text.trim()
    || Object.values(value.settings?.details ?? {}).find(item => item?.trim())?.trim()
  return fallback?.replace(/\s+/g, ' ') ?? ''
}

export function hasDraftChanges(value: TaskDraft, initial: TaskDraft) {
  const text = value.text.trim()
  const title = value.settings?.title?.trim() ?? ''
  return !!(text || title) && (text !== initial.text.trim() || title !== (initial.settings?.title?.trim() ?? ''))
}

export function draftPrefix(directory: string, project: string, iteration?: string | null, workspace?: string,
  edit?: string, parent?: string, review?: string) {
  return 'octoday-draft-v1:' + JSON.stringify([directory, project, iteration || null, workspace, edit, parent, review]) + ':'
}

export function readDrafts(storage: Pick<Storage, 'length' | 'key' | 'getItem'>, prefix: string): StoredDraft[] {
  const drafts: StoredDraft[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key?.startsWith(prefix)) continue
    try {
      const value = draftSchema.parse(JSON.parse(storage.getItem(key) ?? 'null'))
      if (draftPreview(value)) drafts.push({ key, value })
    } catch { /* Ignore incomplete or incompatible drafts. */ }
  }
  return drafts.sort((a, b) => (b.value.savedAt ?? '').localeCompare(a.value.savedAt ?? ''))
}

export function restoreText(initial: string, current: string, saved: string) {
  if (current === initial || current === saved) return saved
  if (initial && saved.startsWith(initial)) saved = saved.slice(initial.length).trimStart()
  return [current, saved].filter(Boolean).join('\n\n')
}
