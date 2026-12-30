import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import type { WorkspaceToolCall } from '../shared/workspace-tools.ts'

export type LocalMcpConnection = { origin: string; secret: string }

function authorization(secret: string, workspace: string) {
  return createHmac('sha256', secret).update(workspace).digest('base64url')
}

export function localMcpAuthorized(secret: string, workspace: string, header: string | undefined) {
  if (!header || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return false
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(authorization(secret, workspace)))
}

export async function callLocalWorkspaceTool(file: string, directory: string, request: WorkspaceToolCall, signal: AbortSignal) {
  return withWorkspaceClient(file, directory, signal, async client => {
    const { CallToolResultSchema } = await import('@modelcontextprotocol/sdk/types.js')
    return CallToolResultSchema.parse(await client.callTool(request, CallToolResultSchema, { signal }))
  })
}

export async function withWorkspaceClient<T>(file: string, directory: string, signal: AbortSignal, read: (client: McpClient) => T,
  options: { callType?: 'tool' | 'hook' | 'validation' } = {}) {
  const connection = JSON.parse(await readFile(file, 'utf8')) as LocalMcpConnection
  const url = new URL(connection.origin)
  if (url.origin !== connection.origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
    || typeof connection.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(connection.secret)) throw new Error('OctoDay 本机连接配置无效')
  url.pathname = '/mcp/workspace'
  url.searchParams.set('workspace', directory)
  if (options.callType === 'hook') url.searchParams.set('hook', 'cursor')
  if (options.callType === 'validation') url.searchParams.set('validation', '1')
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  ])
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { signal, headers: { Authorization: `Bearer ${authorization(connection.secret, directory)}` } },
  })
  const client = new Client({ name: 'octoday-local', version: '0.1.0' })
  try {
    await client.connect(transport)
    return await read(client)
  } finally {
    await client.close()
  }
}
