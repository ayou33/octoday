import { maxGoalImageBytes, maxGoalImages } from '../../shared/goal-images.ts'

export const collaborationDefaults = {
  inviteTtlMs: 7 * 24 * 60 * 60 * 1000,
  recoveryInviteTtlMs: 24 * 60 * 60 * 1000,
  persistentIdleMs: 30 * 24 * 60 * 60 * 1000,
  persistentAbsoluteMs: 90 * 24 * 60 * 60 * 1000,
  temporaryIdleMs: 2 * 60 * 60 * 1000,
  guestQuotaBytes: 200 * 1024 * 1024,
  globalQuotaBytes: 2 * 1024 * 1024 * 1024,
  tempAttachmentTtlMs: 24 * 60 * 60 * 1000,
  requestRetentionMs: 30 * 24 * 60 * 60 * 1000,
  imageMaxSide: 8192,
  imageMaxPixels: 40_000_000,
  imageMaxBytes: maxGoalImageBytes,
  imageMaxCount: maxGoalImages,
  titleMax: 150,
  descriptionMax: 20_000,
  expectedResultMax: 10_000,
  linksMaxCount: 10,
  linkMaxLength: 2_000,
  bodyLimitBytes: 16 * 1024 * 1024,
  writePerSessionPerMinute: 10,
  writePerIpPerMinute: 60,
} as const

export type CollaborationDefaults = { -readonly [K in keyof typeof collaborationDefaults]: number }

export const collaborationRequestTypes = ['requirement', 'defect', 'adjustment', 'material', 'other'] as const
export type CollaborationRequestType = (typeof collaborationRequestTypes)[number]

export const collaborationRequestStatuses = ['pending', 'needs_info', 'withdrawn', 'rejected', 'collected', 'approved'] as const
export type CollaborationRequestStatus = (typeof collaborationRequestStatuses)[number]

export const collaborationReviewDecisions = ['approved', 'needs_info', 'rejected'] as const
export type CollaborationReviewDecision = (typeof collaborationReviewDecisions)[number]

export const collaborationInviteKinds = ['invite', 'recovery'] as const
export type CollaborationInviteKind = (typeof collaborationInviteKinds)[number]

export const collaborationSessionModes = ['persistent', 'temporary'] as const
export type CollaborationSessionMode = (typeof collaborationSessionModes)[number]

export const collaborationProvenanceKinds = ['owner', 'external', 'unknown'] as const
export type CollaborationProvenanceKind = (typeof collaborationProvenanceKinds)[number]

export type CollaborationAttachmentInput = { mimeType?: string; data: string }

export type CollaborationRequestInput = {
  title: string
  description: string
  expectedResult?: string
  links?: string[]
  attachments?: CollaborationAttachmentInput[]
}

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

export type CollaborationRequestView = {
  previousId?:string
  cleaned?:boolean
  id: string
  iterationId: string
  type: CollaborationRequestType
  status: CollaborationRequestStatus
  currentVersion: number
  title: string
  description: string
  expectedResult: string
  links: string[]
  attachmentIds: string[]
  externalNote: string
  createdAt: number
  updatedAt: number
}

export type CollaborationIterationPublic = {
  id: string
  name: string
  description: string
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

export function validateCollaborationLinks(links: readonly string[] | undefined, defaults: CollaborationDefaults = collaborationDefaults): string[] {
  if (!links?.length) return []
  if (links.length > defaults.linksMaxCount) throw new Error('链接数量超过上限')
  return links.map(raw => {
    const value = raw.trim()
    if (!value || value.length > defaults.linkMaxLength) throw new Error('链接格式无效')
    let url: URL
    try { url = new URL(value) } catch { throw new Error('链接格式无效') }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('链接仅支持 HTTP 或 HTTPS')
    return value
  })
}

export function requestStatusOnWithdraw(status: CollaborationRequestStatus) {
  return status === 'pending' || status === 'needs_info'
}

export function guestStatusForDecision(hasTask: boolean): CollaborationRequestStatus {
  return hasTask ? 'approved' : 'collected'
}
