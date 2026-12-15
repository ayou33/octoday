import { useState } from 'react'
import { taskTypeDefinition } from '../../shared/context.ts'
import { Field, TaskTypeOptions } from './ui.tsx'

export function ExperienceTaskType({ value, change }: { value?: string; change: (value?: string) => void }) {
  const [custom, setCustom] = useState(() => !!value && !taskTypeDefinition(value))
  return <>
    <Field label="适用任务类型"><select value={custom ? 'custom' : value ?? ''} onChange={event => {
      const selected = event.target.value
      setCustom(selected === 'custom')
      change(selected === 'custom' ? '' : selected || undefined)
    }}>
      <option value="">所有任务类型</option>
      <TaskTypeOptions />
      <option value="custom">自定义类型</option>
    </select></Field>
    {custom && <Field label="自定义任务类型"><input required maxLength={100} value={value ?? ''}
      onChange={event => change(event.target.value)} /></Field>}
  </>
}
