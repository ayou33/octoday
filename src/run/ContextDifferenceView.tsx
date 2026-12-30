import { tr } from '../i18n/index.ts'
import { serverMessage } from '../i18n/server-errors.ts'
import type { ContextDifference, ContextDifferenceSubject } from '../../shared/contracts.ts'
import { FoldChevron } from '../components/ui.tsx'

function subjectLabel(subject?: ContextDifferenceSubject) {
  if (!subject) return ''
  if (subject.type === 'project') return tr('run.contextSubjectProject')
  if (subject.type === 'iteration') return tr('run.contextSubjectIteration')
  if (subject.type === 'stage') return tr('run.contextSubjectStage', { index: subject.index, name: subject.name })
  if (subject.type === 'account') return tr('run.contextSubjectAccount', { name: subject.name })
  return subject.level === 'iteration'
    ? tr('run.contextIterationResource', { name: subject.name })
    : tr('run.contextProjectResource', { name: subject.name })
}

const kindLabels = {
  get added() { return tr('run.added') }, get removed() { return tr('config.remove') }, get updated() { return tr('run.update') },
  get scope() { return tr('run.scopeChanged') }, get superseded() { return tr('run.supersededChange') },
}

export function ContextDifferenceView({ difference, customPrompt, open }: {
  difference?: ContextDifference; customPrompt?: boolean; open?: boolean
}) {
  if (!difference) return null
  return <>
    {difference.unavailable && <p className="caption">{serverMessage(difference.unavailable)}</p>}
    {difference.incomplete && <p className="caption">{tr('run.incompleteComparison')}</p>}
    {difference.partial && <p className="caption">{tr('run.partialComparison')}</p>}
    {!!difference.changes.length && <details className="event-item" open={open || undefined}>
      <summary>{tr('run.contextChangedSinceSaving')} {difference.changes.length} {tr('experiences.items')}<FoldChevron /></summary>
      <div className="scope-body">
        <p className="caption">{tr('run.theLatestContextWillBeUsed')}</p>
        {difference.changes.map(({ kind, label, subject, before, after, detail, replaced, redacted }, index) => <details className="resource-detail" key={index}>
          <summary>{kindLabels[kind]} · {redacted ? tr('run.removedOrUnavailable') : subjectLabel(subject) || label}{(detail || replaced) ? ' · ' + tr('run.detailReplaces', { name: subjectLabel(replaced) || detail || '' }) : ''}<FoldChevron /></summary>
          {!redacted && <div className="form-columns">
            {before && <div><span className="caption">{tr('run.whenSaved')}</span><pre>{before}</pre></div>}
            {after && <div><span className="caption">{tr('run.current')}</span><pre>{after}</pre></div>}
          </div>}
        </details>)}
        {customPrompt && <p className="caption">{tr('run.customPromptWarning')}</p>}
      </div>
    </details>}
  </>
}
