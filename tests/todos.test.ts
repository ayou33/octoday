import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parseDocTodos, scanDocsTodos } from '../server/todos/docs.ts'
import { addManualTodo, readManualTodos, removeManualTodo, todosFilePath, updateManualTodo } from '../server/todos/store.ts'
import { HttpError } from '../server/errors.ts'
import { todoCreateSchema } from '../shared/todos.ts'

async function tempDirectory(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-todos-'))
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }))
  return directory
}

test('Parse Markdown todos: checkbox state, heading levels, line numbers, and code fences', () => {
  const source = [
    '# 模块说明',
    '',
    '说明文字',
    '- [ ] 第一条',
    '  - [x] 嵌套已完成',
    '## 阶段',
    '- [X] 已完成大写',
    '```md',
    '- [ ] 围栏内忽略',
    '```',
    '### 细节',
    '1. [ ] 编号待办',
  ].join('\r\n')
  const items = parseDocTodos(source, 'docs/features/demo/README.md')
  assert.deepEqual(items, [
    { id: 'docs/features/demo/README.md:4', docPath: 'docs/features/demo/README.md', docTitle: '模块说明', heading: '', text: '第一条', checked: false, line: 4 },
    { id: 'docs/features/demo/README.md:5', docPath: 'docs/features/demo/README.md', docTitle: '模块说明', heading: '', text: '嵌套已完成', checked: true, line: 5 },
    { id: 'docs/features/demo/README.md:7', docPath: 'docs/features/demo/README.md', docTitle: '模块说明', heading: '阶段', text: '已完成大写', checked: true, line: 7 },
    { id: 'docs/features/demo/README.md:12', docPath: 'docs/features/demo/README.md', docTitle: '模块说明', heading: '阶段 / 细节', text: '编号待办', checked: false, line: 12 },
  ])
})

test('Use the filename as the document title when there is no H1', () => {
  const items = parseDocTodos('- [ ] 一项\n', 'docs/plan.md')
  assert.equal(items[0].docTitle, 'plan')
})

test('Scan the docs directory and return relative paths', async t => {
  const root = await tempDirectory(t)
  await mkdir(join(root, 'docs', 'features', 'alpha'), { recursive: true })
  await writeFile(join(root, 'docs', 'features', 'alpha', 'README.md'), '# Alpha\n\n- [ ] A\n')
  await writeFile(join(root, 'docs', 'root.md'), '# Root\n\n- [x] B\n')
  await writeFile(join(root, 'docs', 'notes.txt'), '- [ ] 忽略\n')
  const items = await scanDocsTodos(root)
  assert.deepEqual(items.map(item => [item.docPath, item.docTitle, item.text, item.checked]), [
    ['docs/features/alpha/README.md', 'Alpha', 'A', false],
    ['docs/root.md', 'Root', 'B', true],
  ])
  assert.deepEqual(await scanDocsTodos(join(root, 'missing')), [])
})

test('Manual todos write to a separate JSON file and persist serially', async t => {
  const directory = await tempDirectory(t)
  assert.deepEqual(await readManualTodos(directory), [])
  const first = await addManualTodo(directory, { title: '  第一条  ' }, Date.parse('2026-01-01T00:00:00.000Z'))
  const second = await addManualTodo(directory, { title: '第二条' }, Date.parse('2026-01-02T00:00:00.000Z'))
  assert.equal(first.title, '第一条')
  assert.equal(second.title, '第二条')
  const saved = JSON.parse(await readFile(todosFilePath(directory), 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.items.length, 2)
  assert.deepEqual((await readManualTodos(directory)).map(item => item.title), ['第二条', '第一条'])
})

test('Corrupt JSON files fail without being overwritten', async t => {
  const directory = await tempDirectory(t)
  await writeFile(todosFilePath(directory), '{broken')
  await assert.rejects(() => readManualTodos(directory), (error: unknown) => error instanceof HttpError && error.status === 500)
  await assert.rejects(() => addManualTodo(directory, { title: '新项' }), (error: unknown) => error instanceof HttpError)
  assert.equal(await readFile(todosFilePath(directory), 'utf8'), '{broken')
})

test('Manual todos can be edited and deleted; missing items return 404', async t => {
  const directory = await tempDirectory(t)
  const first = await addManualTodo(directory, { title: '原内容' }, Date.parse('2026-01-01T00:00:00.000Z'))
  const second = await addManualTodo(directory, { title: '保留项' }, Date.parse('2026-01-02T00:00:00.000Z'))
  const updated = await updateManualTodo(directory, first.id, { title: '  新内容  ' })
  assert.equal(updated.title, '新内容')
  assert.equal(updated.createdAt, first.createdAt)
  assert.deepEqual((await readManualTodos(directory)).map(item => [item.id, item.title]), [[second.id, '保留项'], [first.id, '新内容']])
  await assert.rejects(() => updateManualTodo(directory, 'missing', { title: '无效' }), (error: unknown) => error instanceof HttpError && error.status === 404)
  const removed = await removeManualTodo(directory, first.id)
  assert.equal(removed.title, '新内容')
  assert.deepEqual((await readManualTodos(directory)).map(item => item.id), [second.id])
  await assert.rejects(() => removeManualTodo(directory, first.id), (error: unknown) => error instanceof HttpError && error.status === 404)
})

test('Input validation for creating todos', () => {
  assert.deepEqual(todoCreateSchema.parse({ title: '  有效  ' }), { title: '有效' })
  assert.throws(() => todoCreateSchema.parse({ title: '   ' }))
  assert.throws(() => todoCreateSchema.parse({ title: 'x'.repeat(201) }))
  assert.throws(() => todoCreateSchema.parse({ title: '有效', extra: true }))
})
