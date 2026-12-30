import type { Resource } from './contracts.ts'
import type { ResourceIssueCode } from './facts.ts'
import type { ExperienceStatus } from './project-experiences.ts'

export type KnowledgeMaintenanceMember = {
  id: string
  revision: number
  text: string
  status: ExperienceStatus
  iterationId?: string
}

export type KnowledgeMaintenancePage = {
  items: KnowledgeMaintenanceItem[]
  total: number
  offset: number
  limit: number
  hasMore: boolean
  nextOffset?: number
}

export type KnowledgeMaintenanceItem = {
  fingerprint: string
  kind: 'resource_issue' | 'memory_pair' | 'memory_feedback' | 'material_advice'
  priority: number
  severity: 'actionable' | 'suggestion'
  projectId: string
  iterationId?: string
  resourceId?: string
  resourceIterationId?: string
  name?: string
  code?: ResourceIssueCode | 'memory_conflict' | 'memory_similar' | 'memory_inapplicable' | 'material_outdated' | 'material_critical' | 'material_related'
  params?: Record<string, string>
  memoryIds?: string[]
  baseRevision?: number
  otherRevision?: number
  text?: string
  existingText?: string
  relation?: 'similar' | 'conflict'
  count?: number
  applyChange?: Partial<Resource>
  recheckable?: boolean
  memoryStatus?: ExperienceStatus
  memberCount?: number
  variantCount?: number
  members?: KnowledgeMaintenanceMember[]
}
