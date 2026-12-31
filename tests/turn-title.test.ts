import assert from 'node:assert/strict'
import { test } from 'node:test'
import { turnTitle } from '../src/run/log/turn-title.ts'

const display = (text: string) => turnTitle(text).parts.map(part => part.text).join('')

test('Turn titles use the first line and truncate on whole characters', () => {
  const emoji = '👩🏽‍💻'
  assert.equal(display('普通标题\r\n目标正文'), '普通标题')
  assert.equal(display(emoji.repeat(80)), emoji.repeat(80))
  assert.equal(display(emoji.repeat(81)), emoji.repeat(79) + '…')
})

test('Titles shorten URLs while keeping the full address and surrounding text', () => {
  const url = 'https://example.com/' + 'long-path/'.repeat(20) + '?query=1'
  const title = turnTitle(`第 1 轮 · 查看（${url}），修复问题`)
  assert.deepEqual(title.parts, [
    { text: '第 1 轮 · 查看（' },
    { text: 'example.com…', url },
    { text: '），修复问题' },
  ])
  assert.equal(display('任'.repeat(80) + ' ' + url), '任'.repeat(79) + '…')
})
