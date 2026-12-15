import { useState } from 'react'
import type { Project } from '../../shared/contracts.ts'
import { experienceTextLimit, knowledgeLabels } from '../../shared/project-experiences.ts'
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
  return <Dialog title={source ? '记住这条' : '新增记忆'} onClose={close}>
    <EditForm onClose={close} onSubmit={save} submitLabel={fact ? '保存到待确认' : '保存并启用'}
      submitDisabled={!text.trim() || text.length > experienceTextLimit || (!source && !projectId)}>
      {!source && <Field label="所属项目"><select value={projectId} onChange={event => setProjectId(event.target.value)}>
        <option value="">选择项目</option>
        {projects?.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></Field>}
      <div className="form-columns">
        <Field label="记忆类型"><select value={knowledge} onChange={event => setKnowledge(event.target.value)}>
          {Object.entries(knowledgeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></Field>
        {source && <Field label="适用范围"><select value={iteration ? 'iteration' : 'project'} onChange={event => setIteration(event.target.value === 'iteration')}>
          <option value="project">来源项目</option>
          {source.hasIteration && <option value="iteration">仅来源迭代</option>}
        </select></Field>}
      </div>
      <Field label="记忆正文" detail={text.length > experienceTextLimit ? '请精简至 600 字以内，原消息不会被修改。' : text.length + ' / ' + experienceTextLimit}>
        <textarea rows={6} value={text} onChange={event => setText(event.target.value)}
          placeholder={knowledge === 'decision' ? '记录已确认的决定、原因和适用条件' : '填写后续任务需要参考的内容'} />
      </Field>
      {!fact && <Field label="触发词（可选）" detail="多个词用逗号分隔，留空时按原有匹配规则选用。">
        <input maxLength={150} value={trigger} onChange={event => setTrigger(event.target.value)} />
      </Field>}
      <p className="caption">{fact ? '业务事实需在记忆库中审核并转为要素。' : '请核对内容并移除敏感信息。启用后，符合条件的本机任务可引用这条记忆。'}</p>
    </EditForm>
  </Dialog>
}
