import { tr } from '../i18n/index.ts'
import { knowledgeLabels } from '../i18n/labels.ts'
import { useState } from 'react'
import type { Project } from '../../shared/contracts.ts'
import { experienceTextLimit } from '../../shared/project-experiences.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, Field } from '../components/ui.tsx'

type Source = { runId: string; turnId: string; field: 'input' | 'reply'; text: string; hasIteration: boolean }

export function MemoryDialog({ source, projects, initialProject, close, saved }: {
  source?: Source; projects?: Project[]; initialProject?: string; close: () => void
  saved: (status: 'active' | 'pending', projectId: string) => void
}) {
  const [projectId, setProjectId] = useState(initialProject ?? '')
  const [iteration, setIteration] = useState(false)
  const [knowledge, setKnowledge] = useState(source ? 'decision' : 'practice')
  const [text, setText] = useState(source?.text.trim() ?? '')
  const [trigger, setTrigger] = useState('')
  const fact = knowledge === 'fact'
  async function save() {
    const origin = source ? { kind: 'message', runId: source.runId, turnId: source.turnId, field: source.field,
      scope: iteration ? 'iteration' : 'project' } : { kind: 'project', projectId }
    const result = await request<{ status: 'active' | 'pending' }>('/experiences/remember', 'POST',
      { origin, text, knowledge, trigger: fact ? undefined : trigger.trim() || undefined })
    saved(result.status, projectId)
  }
  return <Dialog title={source ? tr('experiences.rememberThis') : tr('experiences.addMemory')} onClose={close}>
    <EditForm onClose={close} onSubmit={save} submitLabel={fact ? tr('experiences.saveForReview') : tr('experiences.saveAndEnable')}
      submitDisabled={!text.trim() || text.length > experienceTextLimit || (!source && !projectId)}>
      {!source && <Field label={tr('experiences.project')}><select value={projectId} onChange={event => setProjectId(event.target.value)}>
        <option value="">{tr('experiences.chooseProject')}</option>
        {projects?.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></Field>}
      <div className="form-columns">
        <Field label={tr('experiences.memoryType')}><select value={knowledge} onChange={event => setKnowledge(event.target.value)}>
          {Object.entries(knowledgeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></Field>
        {source && <Field label={tr('config.commandScope')}><select value={iteration ? 'iteration' : 'project'} onChange={event => setIteration(event.target.value === 'iteration')}>
          <option value="project">{tr('experiences.sourceProject')}</option>
          {source.hasIteration && <option value="iteration">{tr('experiences.sourceIterationOnly')}</option>}
        </select></Field>}
      </div>
      <Field label={tr('experiences.memoryText')} detail={text.length > experienceTextLimit ? tr('experiences.memoryLengthHint') : text.length + ' / ' + experienceTextLimit}>
        <textarea rows={6} value={text} onChange={event => setText(event.target.value)}
          placeholder={knowledge === 'decision' ? tr('experiences.decisionPlaceholder') : tr('experiences.enterContextForFutureTasks')} />
      </Field>
      {!fact && <Field label={tr('experiences.triggersOptional')} detail={tr('experiences.separateWithCommasLeaveBlankFor')}>
        <input maxLength={150} value={trigger} onChange={event => setTrigger(event.target.value)} />
      </Field>}
      <p className="caption">{fact ? tr('experiences.reviewBusinessFactsInMemoryAnd') : tr('experiences.memoryPrivacyHint')}</p>
    </EditForm>
  </Dialog>
}
