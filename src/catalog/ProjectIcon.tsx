import { Archive, Folder } from 'lucide-react'
import type { Project } from '../../shared/contracts.ts'
import { projectIconUrl } from '../../shared/project-icons.ts'

export function ProjectIcon({ project, size = 17, archived = false, className }: {
  project?: Pick<Project, 'id' | 'icon'> | null
  size?: number
  archived?: boolean
  className?: string
}) {
  const icon = project?.icon
  const slot = className ? `project-icon ${className}` : 'project-icon'
  const style = { width: size, height: size }
  if (archived) {
    return <span className={slot} style={style} aria-hidden="true"><Archive size={size} /></span>
  }
  if (icon?.kind === 'emoji') {
    return <span className={slot} style={style} aria-hidden="true">
      <span className="project-icon-emoji">{icon.emoji}</span>
    </span>
  }
  if (icon?.kind === 'image' && project?.id) {
    return <span className={slot} style={style} aria-hidden="true">
      <img className="project-icon-image" src={projectIconUrl(project.id, icon.revision ?? 1)}
        alt="" width={size} height={size} draggable={false} />
    </span>
  }
  return <span className={slot} style={style} aria-hidden="true"><Folder size={size} /></span>
}
