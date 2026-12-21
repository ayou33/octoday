// Compatibility for clients using the original Cursor report names.
export type { McpStatus as CursorMcpStatus, McpServer as CursorMcpServer, McpReport as CursorMcpReport,
  McpSnapshot as CursorMcpSnapshot } from './engine-mcp.ts'
export type CursorDirectoryTrust = 'trusted' | 'required' | 'unknown'
