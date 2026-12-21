export type McpStatus = 'ready' | 'requires_authentication' | 'unapproved' | 'disabled' | 'loading' | 'error' | 'unknown'
export type McpServer = { id: string; status: McpStatus; authorization?: 'automatic' | 'manual'
  auth?: 'none' | 'signed_in' | 'required' | 'unknown'
  tools?: number
  recheck?: boolean
  acpStatus?: McpStatus | 'absent'
  acpOnly?: boolean
}
export type DirectoryTrust = {
  state: 'trusted' | 'required' | 'unknown' | 'not_applicable'
  checkedAt: number
  evidence?: 'session' | 'request' | 'configuration' | 'claude_cli'
  approvalPending?: boolean
  projectConfig?: 'loaded' | 'skipped' | 'unknown'
  error?: 'missing' | 'login' | 'probe'
}
export type McpLogin = { server: string; directory: string; scope?: string }
export type McpReport = {
  directory: string
  servers: McpServer[]
  scope?: string
  incomplete?: boolean
  claude?: { cli: 'checked' | 'missing' | 'unsupported' | 'failed'; acp: 'unchecked' | 'blocked' | 'checked' | 'unsupported' | 'failed' }
  listError?: boolean
  inventory?: 'thread' | 'global' | 'unknown' | 'unsupported'
  loginIssue?: 'unsupported' | 'failed' | 'timeout' | 'reload'
  trust?: DirectoryTrust
}
export type McpSnapshot = McpReport & {
  projectId: string
  checkedAt: number
  failed?: boolean
  error?: 'missing' | 'list'
}
