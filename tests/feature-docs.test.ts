import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')
const modules = resolve(root, 'docs/features')
const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const folders = readdirSync(modules, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
const index = resolve(modules, 'README.md')

test('模块说明与索引一一对应，实施状态一致', () => {
  const entries = [...read(index).matchAll(/^\| \[[^\]]+\]\(([a-z0-9-]+)\/README\.md\) \| ([^|]+?) \|/gm)]
  assert.deepEqual(entries.map(match => match[1]).sort(), [...folders].sort())
  for (const [, folder, status] of entries) {
    const text = read(resolve(modules, folder, 'README.md'))
    assert.match(status, /^(规划中|技术验证中|实施中|部分实施|已实施|已停用)$/)
    assert.equal(text.match(/^# .+\n\n状态：(.+)$/m)?.[1], status, folder)
    assert.ok(!existsSync(resolve(modules, folder, 'plan.md')), folder)
  }
})

test('产品定位先于演进目标，架构及模块说明的相对链接可用', () => {
  const rules = resolve(root, 'AGENTS.md')
  assert.match(read(rules), /^## 产品定位\n[\s\S]*^## 最高代码规范与演进目标$/m)
  const broken: string[] = []
  for (const file of [rules, resolve(root, 'docs/FEATURES.md'), index, ...folders.map(folder => resolve(modules, folder, 'README.md'))]) {
    for (const [, link] of read(file).matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      if (/^(?:[a-z]+:|\/)/i.test(link)) continue
      if (!existsSync(resolve(dirname(file), decodeURIComponent(link)))) broken.push(`${file}: ${link}`)
    }
  }
  assert.deepEqual(broken, [])
})
