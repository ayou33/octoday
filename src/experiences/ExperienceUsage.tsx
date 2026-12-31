import { useEffect, useState } from 'react'
import type { ExperienceUsePage, LibraryExperience } from '../../shared/project-experiences.ts'
import { read } from '../api.ts'
import { dateTime, DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'
import { tr } from '../i18n/index.ts'
import { executionStatusLabels, promptContextLabels } from '../i18n/labels.ts'
import { pollVisible } from '../poll-visible.ts'
import { pageHash } from '../routes.ts'

function Records({ item }: { item: LibraryExperience }) {
  const [cursors, setCursors] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ url: string; page?: ExperienceUsePage; error?: string }>()
  const cursor = cursors.at(-1)
  const url = '/experiences/' + item.id + '/usage' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')
  useEffect(() => pollVisible(async signal => {
    try {
      const page = await read<ExperienceUsePage>(url, signal)
      if (!signal.aborted) setResult({ url, page })
    } catch (error) {
      if (!signal.aborted) setResult(previous => ({
        url, error: message(error), page: previous?.url === url ? previous.page : undefined,
      }))
    }
  }, 0, 5000, ['experiences', 'runs']), [url, retry])
  const current = result?.url === url ? result : undefined
  const next = current?.page?.next
  return <div className="experience-card-sources">
    <p className="caption">{tr('experiences.usageHint')}</p>
    {!current && <p role="status">{tr('experiences.usageLoading')}</p>}
    {current?.error && <><ErrorLine text={current.error} />
      <button className="button compact" type="button" onClick={() => setRetry(retry + 1)}>{tr('experiences.usageRetry')}</button></>}
    {current?.page?.items.map(row => <div className="experience-source" key={[row.runId, row.stage, row.attempt].join(':')}>
      <div className="experience-source-head">
        <a href={pageHash('runs', row.runId) + '?execution=context&stage=' + row.stage + '&attempt=' + row.attempt}>{row.title}</a>
        <span className="caption">{dateTime(row.at)} · {row.archived ? tr('common.archived') : executionStatusLabels[row.status]}</span>
      </div>
      <div className="caption">{tr('experiences.usagePosition', { version: row.revision, stage: row.stage + 1, attempt: row.attempt })}
        {' · '}{row.handling === 'unknown' ? tr('experiences.usageMissing') : promptContextLabels[row.handling]}
        {row.feedback && ' · ' + tr(row.feedback === 'helpful' ? 'run.helpful' : 'run.notApplicable')}</div>
    </div>)}
    {current?.page && !current.page.items.length && <p className="caption">{tr('experiences.usageEmpty')}</p>}
    {(cursor || next) && <div className="action-row">
      <button type="button" className="button compact" disabled={!cursor} onClick={() => setCursors(cursors.slice(0, -1))}>{tr('experiences.usageNewer')}</button>
      <button type="button" className="button compact" disabled={!next} onClick={() => next && setCursors([...cursors, next])}>{tr('experiences.usageEarlier')}</button>
    </div>}
  </div>
}

export function ExperienceUsage({ item }: { item: LibraryExperience }) {
  const [open, setOpen] = useState(false)
  const usage = item.usage
  if (!usage) return null
  return <details className="resource-detail experience-card-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('experiences.usageTitle')} · {tr('experiences.usageTotals', {
      version: item.contentRevision ?? item.revision, matched: usage.matched, sent: usage.sent,
    })}{usage.lastSent && ' · ' + tr('experiences.usageLast', { date: dateTime(usage.lastSent) })}</DisclosureSummary>
    {open && (usage.records ? <Records item={item} /> : <p className="caption">{tr('experiences.usageEmpty')}</p>)}
  </details>
}
