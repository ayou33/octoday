export type CursorMcpStatus = 'ready' | 'requires_authentication' | 'unapproved' | 'disabled' | 'loading' | 'error' | 'unknown'
export type CursorMcpServer = { id: string; status: CursorMcpStatus }
export type CursorDirectoryTrust = 'trusted' | 'required' | 'unknown'
export type CursorMcpReport = { directory: string; servers: CursorMcpServer[] }
export type CursorMcpSnapshot = CursorMcpReport & {
  projectId: string
  checkedAt: number
  failed?: boolean
  trust?: { state: CursorDirectoryTrust; checkedAt: number }
}

// Only portable identifiers may be passed through Windows CLI wrappers.
export const cursorMcpIdentifier = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u
