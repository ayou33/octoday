import type { Attempt, Resource } from './contracts.ts'

export type MaterialAccess = {
  id: string
  channel: 'http' | 'tool'
  body: number
  reference: number
  failed: number
  pages: number[]
}

export function recordAccess(attempt: Attempt, resource: Resource, channel: MaterialAccess['channel'], result: unknown, page = 1) {
  if (!attempt.materialAccess || attempt.status !== 'running') return
  const id = 'resource:' + resource.id
  const item = attempt.promptContext?.submitted.items.find(row => row.id === id)
  if (!item || item.status === 'excluded' || item.status === 'removed') return
  let entry = attempt.materialAccess.find(row => row.id === id && row.channel === channel)
  if (!entry) {
    entry = { id, channel, body: 0, reference: 0, failed: 0, pages: [] }
    attempt.materialAccess.push(entry)
  }
  const data = result as { readError?: string; content?: unknown; local?: { content?: unknown } } | undefined
  const content = resource.kind === 'file' ? data?.local?.content : data?.content
  if (!data || data.readError) entry.failed++
  else if ((resource.kind === 'url' && !resource.fetch) || typeof content !== 'string' || !content.length) entry.reference++
  else {
    entry.body++
    if (resource.kind === 'url' && !entry.pages.includes(page) && entry.pages.length < 128) entry.pages.push(page)
  }
}

export function accessReport(attempt: Pick<Attempt, 'promptContext' | 'materialAccess'>) {
  if (!attempt.materialAccess) return []
  const records = attempt.materialAccess
  return (attempt.promptContext?.submitted.items ?? []).flatMap(item => {
    if (!item.id.startsWith('resource:') || item.status === 'excluded' || item.status === 'removed') return []
    const reads = records.filter(entry => entry.id === item.id)
    if (!item.critical && !reads.length) return []
    return [{ item, reads, hasBody: reads.some(entry => entry.body > 0) }]
  })
}

export type QualityReport = {
  tasks: number; chains: number; tracked: number; firstReviewed: number; firstPassed: number
  reviews: number; reviewed: number; passed: number; followups: number; retries: number
  critical: number; read: number; sent: number; failed: number; tests: number; passedTests: number
  repeatedPages: number; conflicts: number; labeled: number; predicted: number; matched: number
  goals: number; inferred: number; preparationMs: number; promptChars: number; measured: number
}
