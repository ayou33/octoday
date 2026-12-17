import { tr } from '../i18n/index.ts'
import type { Iteration } from '../../shared/contracts.ts'
import { localPlanDate } from '../../shared/plans.ts'
import { projectActions } from './project-actions.ts'
import type { Props } from './project-actions.ts'

export function ProjectActions(props: Props & { editIteration: (iteration: Iteration) => void }) {
  const groups = projectActions(props, localPlanDate())
  if (!groups.length) return null
  return <section className="panel project-actions" aria-label={tr('projects.needsAttention')}>
    <strong>{tr('projects.needsAttention')}</strong>
    {groups.map(([label, actions]) => <details key={label}>
      <summary>{label} · {actions.length}</summary>
      {actions.map(item => <a key={item.key} href={item.href} onClick={event => {
        if (item.iteration && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault()
          props.editIteration(item.iteration)
        }
      }}>{item.title}{item.detail && <small>{item.detail}</small>}</a>)}
    </details>)}
  </section>
}
