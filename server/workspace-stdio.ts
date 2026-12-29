import { isAbsolute } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { callLocalWorkspaceTool, withWorkspaceClient } from './local-workspace-mcp.ts'
import { workspaceMcp } from './workspace/mcp.ts'

const [file, binding] = process.argv.slice(2)
// Cursor CLI passes the placeholder literally. Bind once at process startup.
const directory = binding === '--claude-cwd' || binding === '${workspaceFolder}' ? process.cwd() : binding
if (!file || !directory || !isAbsolute(file) || !isAbsolute(directory)) throw new Error('缺少 OctoDay 本机连接或工作区')

const instructions = await withWorkspaceClient(file, directory, AbortSignal.timeout(3000), client => client.getInstructions())
  .catch(() => undefined)
const server = workspaceMcp(async (request, signal) => {
  try {
    return await callLocalWorkspaceTool(file, directory, request, AbortSignal.any([signal, AbortSignal.timeout(25_000)]))
  } catch {
    return { isError: true, content: [{ type: 'text', text: '无法连接 OctoDay，请确认本机服务已启动且此工作区已启用共享。' }] }
  }
}, instructions)

await server.connect(new StdioServerTransport())
