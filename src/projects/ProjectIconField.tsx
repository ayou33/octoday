import { tr } from '../i18n/index.ts'
import { useRef, useState } from 'react'
import { Folder, ImagePlus, RotateCcw } from 'lucide-react'
import type { Project } from '../../shared/contracts.ts'
import { maxProjectIconBytes, normalizeProjectEmoji, projectIconTypes, projectIconUrl } from '../../shared/project-icons.ts'
import type { ProjectIconImageType } from '../../shared/project-icons.ts'
import { Field, message } from '../components/ui.tsx'

export type ProjectIconDraft = {
  icon?: Project['icon']
  iconImage?: { mimeType: ProjectIconImageType; data: string }
  previewUrl?: string
}

export function projectIconPayload(draft: ProjectIconDraft) {
  const { icon, iconImage } = draft
  return icon ? { icon, ...(iconImage ? { iconImage } : {}) } : { icon: null as null }
}

export function ProjectIconField({ projectId, value, onChange }: {
  projectId?: string
  value: ProjectIconDraft
  onChange: (value: ProjectIconDraft) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const emoji = value.icon?.kind === 'emoji' ? value.icon.emoji : ''

  function clearPreview(next: ProjectIconDraft) {
    if (value.previewUrl) URL.revokeObjectURL(value.previewUrl)
    onChange(next)
  }

  async function pickImage(file?: File | null) {
    setError('')
    if (!file) return
    if (!projectIconTypes.includes(file.type as ProjectIconImageType)) {
      setError(tr('projects.chooseAPngJpegWebpOr'))
      return
    }
    if (file.size > maxProjectIconBytes) {
      setError(tr('projects.projectIconsMustBe1Mb'))
      return
    }
    try {
      const buffer = await file.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      const data = btoa(binary)
      const mimeType = file.type as ProjectIconImageType
      if (value.previewUrl) URL.revokeObjectURL(value.previewUrl)
      onChange({
        icon: { kind: 'image', mimeType },
        iconImage: { mimeType, data },
        previewUrl: URL.createObjectURL(file),
      })
    } catch (err) {
      setError(message(err))
    }
  }

  return <Field label={tr('projects.projectIcon')}>
    <div className="project-icon-field">
      <div className="project-icon-preview" aria-hidden="true">
        {value.previewUrl ? <img className="project-icon-image" src={value.previewUrl} alt="" />
          : value.icon?.kind === 'image' && projectId
            ? <img className="project-icon-image" src={projectIconUrl(projectId, value.icon.revision ?? 1)} alt="" />
            : value.icon?.kind === 'emoji' ? <span className="project-icon-emoji">{value.icon.emoji}</span>
              : <Folder size={20} />}
      </div>
      <div className="project-icon-controls">
        <label className="project-icon-emoji-input">
          <input maxLength={16} placeholder={tr('projects.emojiEG')} value={emoji} onChange={event => {
            setError('')
            const next = normalizeProjectEmoji(event.target.value)
            if (!event.target.value.trim()) return clearPreview({ icon: undefined })
            clearPreview({ icon: { kind: 'emoji', emoji: next ?? event.target.value } })
          }} />
        </label>
        <div className="project-icon-actions">
          <button type="button" className="button compact" data-file-picker onClick={() => input.current?.click()}>
            <ImagePlus size={15} aria-hidden="true" />{tr('projects.chooseImage')} </button>
          <button type="button" className="button compact" disabled={!value.icon && !value.iconImage}
            onClick={() => { setError(''); clearPreview({ icon: undefined }) }}>
            <RotateCcw size={15} aria-hidden="true" />{tr('projects.reset')} </button>
        </div>
        <p className="caption">{tr('projects.defaultsToAFolderChooseAn')}</p>
        {error && <p className="error-text">{error}</p>}
      </div>
      <input ref={input} type="file" accept={projectIconTypes.join(',')} hidden
        onChange={event => { void pickImage(event.target.files?.[0]); event.target.value = '' }} />
    </div>
  </Field>
}
