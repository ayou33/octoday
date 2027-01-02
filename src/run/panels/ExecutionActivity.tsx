import { useState } from 'react'
import { Dialog, dateTime, formatDuration } from '../../components/ui.tsx'
import { tr } from '../../i18n/index.ts'
import type { Run } from '../../../shared/contracts.ts'
import type { ActivityFact } from '../log/execution-activity.ts'

const labels = {
  read: 'run.activityRead', edit: 'run.activityEdit', command: 'run.activityCommand',
  tool: 'run.activityTool', thinking: 'run.thinking', output: 'run.activityOutput',
} as const

function describe(fact: ActivityFact) {
  const state = fact.state === 'seen' ? '' : tr(fact.state === 'completed' ? 'run.activityDone' : 'run.activityFailure')
  return [tr(labels[fact.kind]), state].filter(Boolean).join(' · ')
}

export function ExecutionActivity({ run, recent, offline, historical, onReturn }: {
  run: Run; recent?: ActivityFact[]; offline: boolean; historical: boolean; onReturn: () => void
}) {
  const [open, setOpen] = useState(false)
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  const progress = tr('run.stageFraction', { index: run.stageIndex + 1, total: run.stages.length })
  const stageLabel = [progress, stage.name, attempt && tr('tasks.attemptNumber', { number: attempt.number })].filter(Boolean).join(' · ')
  const last = recent?.[0]
  const text = offline ? tr('run.connectionLostReconnecting') : historical ? tr('run.activityBack')
    : last ? [describe(last), tr('run.activityAgo', { time: formatDuration(Date.now() - Date.parse(last.at)) })].join(' · ')
    : stage.kind === 'test' ? tr('run.testing') : run.templateName ? progress : tr('run.activityRecent')
  return <>
    <button className="run-fact" type="button" title={text} onClick={() => historical && !offline ? onReturn() : setOpen(true)}>{text}</button>
    {open && <Dialog title={tr('run.activityRecent')} note={stageLabel} onClose={() => setOpen(false)}>
      <div className="dialog-body run-activity">
        {offline ? <p className="caption">{tr('run.connectionLostReconnecting')}</p> : recent?.length
          ? <ol className="run-recent-facts">{recent.map(fact =>
            <li key={fact.seq} data-state={fact.state}>
              <time dateTime={fact.at}>{dateTime(fact.at)}</time>
              <span className="run-recent-fact-text">
                {tr(labels[fact.kind])}
                {fact.state !== 'seen' && <small>{tr(fact.state === 'completed' ? 'run.activityDone' : 'run.activityFailure')}</small>}
              </span>
            </li>)}</ol>
          : <p className="caption">{tr('run.activityUnavailable')}</p>}
      </div>
    </Dialog>}
  </>
}
