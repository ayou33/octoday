import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = path.resolve(import.meta.dirname, '..')

test('前端不引用服务端实现，协作公开契约只依赖 shared', () => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full)
    }
  }
  walk(path.join(root, 'src'))
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /from\s+['"][^'"]*server\//, `${path.relative(root, file)} 不应直接引用 server/ 模块`)
  }
  const sharedContract = fs.readFileSync(path.join(root, 'shared/collaboration.ts'), 'utf8')
  assert.doesNotMatch(sharedContract, /from\s+['"][^'"]*server\//, 'shared/collaboration.ts 不得依赖 server/ 模块')
})
