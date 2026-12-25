import type { Entity, Run } from './contracts.ts'
import type { ProgressEvent } from './collaboration-progress.ts'
import type { dispatchSchema } from './schemas.ts'

type ReviewDispatch = ReturnType<typeof dispatchSchema.parse>

export type CollaborationRequestVersionView = {
  cleaned?: boolean
  version: number
  title: string
  description: string
  expectedResult: string
  links: string[]
  attachmentIds: string[]
  createdAt: number
}

export type CollaborationGuestView = {
  id: string
  name: string
  note: string
  disabled: boolean
  lastIp: string
  lastSeenAt: number
  createdAt: number
  iterations: string[]
  requestCount: number
  attachmentCount: number
}

export type PreparedReviewPlan = {
  reviewId: string
  idempotencyKey: string
  requestId: string
  version: number
  guestId: string
  projectId: string
  iterationId: string
  requestType: string
  taskId?: string
  candidates: Entity<'resources'>[]
  preview: {
    resources: { id: string; name: string; kind: string; iterationId?: string }[]
    stages: { name: string; allResources: boolean; resourceIds: string[] }[]
    delivery?: { name: string; text?: string; items: { name: string; selected: boolean; appended: boolean; mode: 'auto' | 'on-demand' | 'excluded' | 'local' }[] }[]
    instructionSnapshot?: Run['instructionSnapshot']
    provenanceIssues: string[]
    text?: string
    contextItems?: { id: string; status: string; label?: string }[]
    goalImages: { id: string; offset: number; attachmentId?: string }[]
  }
  fingerprint: string
  taskInput?: ReviewDispatch
  taskRun?: Run
  goalImagesWithContent?: NonNullable<ReviewDispatch['goalImages']>
  normalizedResources: Entity<'resources'>[]
  createdTask: boolean
  createdAt: number
}

export type CollaborationServiceConfigView = { host: string; port: number; dns: string }

export type CollaborationRelatedTaskView = {
  id: string
  title: string
  status: string
  missing: boolean
  archived: boolean
  parentId: string
}

export type CollaborationStatusRequestView = {
  previousId: string | undefined
  phase: string
  round: number
  revision: number
  events: ProgressEvent[]
  elementNames: string[]
  candidates: { id: string; title: string }[]
  tasks: CollaborationRelatedTaskView[]
  title: string
  version: number
  taskMissing: boolean
  id: string
  guestId: string
  guestName: string
  guestDeleted: boolean
  status: string
  type: string
  updatedAt: number
  taskId: string
  elements: string[]
  internalNote: string
  externalNote: string
  versions: CollaborationRequestVersionView[]
}

export type CollaborationStatusData = {
  addresses: string[]
  url: string | undefined
  tls: { certificate: string; fingerprint: string; expires: string } | undefined
  bytes: number
  autoStart: boolean
  autoStartError: string
  lastConfig: CollaborationServiceConfigView | undefined
  protected: boolean
  transfer: { source: string; target: string; result: string } | undefined
  iterations: { id: string; projectId: string; name: string; open: boolean; title: string; description: string; pending: number }[]
  guests: CollaborationGuestView[]
  requestCount: number
  processedCount: number
  page: number
  lastPage: number
  requests: CollaborationStatusRequestView[]
}

export type CollaborationPendingItem = {
  id: string
  iterationId: string
  iteration: string
  project: string
  projectId: string
  phase: string
  title: string
  version: number
  guestName: string
  guestDeleted: boolean
  updatedAt: number
}

export type CollaborationPendingList = CollaborationPendingItem[]

export type CollaborationStorageUsageData = {
  token: string
  requests: { id: string; title: string; version: number }[]
  bytes: number
  collected: number
  used: number
  database: number
  globalLimit: number
  guestLimit: number
  days: number
  guests: { id: string; name: string; bytes: number }[]
}
