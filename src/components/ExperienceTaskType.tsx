import { Select } from './Select.tsx'
import { tr } from '../i18n/index.ts'
import { taskTypeDefinition } from '../i18n/labels.ts'
import { useState } from 'react'

import { Field, TaskTypeOptions } from './ui.tsx'

export function ExperienceTaskType({ value, change }: { value?: string; change: (value?: string) => void }) {
  const [custom, setCustom] = useState(() => !!value && !taskTypeDefinition(value))
  return <>
    <Field label={tr('components.applicableTaskTypes')}><Select value={custom ? 'custom' : value ?? ''} onChange={event => {
      const selected = event.target.value
      setCustom(selected === 'custom')
      change(selected === 'custom' ? '' : selected || undefined)
    }}>
      <option value="">{tr('components.allTaskTypes')}</option>
      <TaskTypeOptions />
      <option value="custom">{tr('projects.customType')}</option>
    </Select></Field>
    {custom && <Field label={tr('tasks.customTaskType')}><input required maxLength={100} value={value ?? ''}
      onChange={event => change(event.target.value)} /></Field>}
  </>
}
