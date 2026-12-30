// Minimal stdio MCP server for isolated engine probes. No external I/O.
import { createInterface } from 'node:readline'

const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
createInterface({ input: process.stdin }).on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') {
    const version = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2024-11-05'
    send({ id: message.id, result: { protocolVersion: version, capabilities: { tools: {} },
      serverInfo: { name: 'octoday-fixture', version: '1.0.0' } } })
  } else if (message.method === 'tools/list') {
    send({ id: message.id, result: { tools: [{ name: 'read-fixture', description: 'Within the isolated fixture only',
      inputSchema: { type: 'object', properties: {} } }] } })
  } else if (message.id !== undefined && message.method !== undefined) {
    send({ id: message.id, result: {} })
  }
})
