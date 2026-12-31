import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fencedCodeFromNode, unbalancedBraces } from '../src/run/markdown-code.ts'

test('Restore code blocks where CommonMark consumes a leading brace into the info string', () => {
  const restored = fencedCodeFromNode({
    type: 'element',
    tagName: 'code',
    properties: { className: ['language-{'] },
    children: [{ type: 'text', value: '\n  "mcpServers": {\n    "figma": {}\n  }\n}\n' }],
  })
  assert.deepEqual(restored, {
    language: 'json',
    text: '{\n  "mcpServers": {\n    "figma": {}\n  }\n}\n',
    incomplete: false,
  })
  assert.match(restored!.text, /\}\s*\}\s*$/)
})

test('Keep full fenced language code blocks, including trailing braces', () => {
  const body = '{\n  "mcpServers": {\n    "figma": { "url": "x" }\n  }\n}\n'
  const fenced = fencedCodeFromNode({
    type: 'element',
    tagName: 'code',
    properties: { className: ['language-json'] },
    children: [{ type: 'text', value: body }],
  })
  assert.equal(fenced?.language, 'json')
  assert.equal(fenced?.text, body)
  assert.equal(fenced?.incomplete, false)
})

test('Concatenate multiple text children to avoid truncation on download/copy', () => {
  const fenced = fencedCodeFromNode({
    type: 'element',
    tagName: 'code',
    properties: { className: ['language-json'] },
    children: [
      { type: 'text', value: '{\n  "a": 1' },
      { type: 'text', value: '\n}\n' },
    ],
  })
  assert.equal(fenced?.text, '{\n  "a": 1\n}\n')
})

test('Recognize Cursor line references and flag unclosed MCP config', () => {
  const path = String.raw`C:\Users\ayooo\.cursor\plugins\cache\cursor-public\figma\hash\mcp.json`
  const truncated = '{\n  "mcpServers": {\n    "figma": {\n      "type": "http",\n      "url": "https://mcp.figma.com/mcp",\n'
  assert.equal(unbalancedBraces(truncated), true)
  const fenced = fencedCodeFromNode({
    type: 'element',
    tagName: 'code',
    properties: { className: [`language-1:6:${path}`] },
    children: [{ type: 'text', value: truncated }],
  })
  assert.equal(fenced?.language, 'json')
  assert.equal(fenced?.incomplete, true)
  assert.deepEqual(fenced?.citation, { start: 1, end: 6, path, name: 'mcp.json' })
  assert.equal(fenced?.text.endsWith('}}'), false)
})
