import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { manualTodoFileSchema, todoCreateSchema, todoUpdateSchema } from '../../shared/todos.ts'
import type { ManualTodo, TodoCreate, TodoUpdate } from '../../shared/todos.ts'
import { HttpError } from '../errors.ts'

let writes: Promise<unknown> = Promise.resolve()

export function todosFilePath(dataDirectory: string) {
  return resolve(dataDirectory, 'todos.json')
}

function corrupt(): never {
  throw HttpError.coded(500, 'internal_error')
}

export async function readManualTodos(dataDirectory: string): Promise<ManualTodo[]> {
  const file = todosFilePath(dataDirectory)
  let source: string
  try {
    source = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  let parsed: unknown
  try { parsed = JSON.parse(source) }
  catch { corrupt() }
  const result = manualTodoFileSchema.safeParse(parsed)
  if (!result.success) corrupt()
  return [...result.data.items].sort((left, right) => right.createdAt.localeCompare(left.createdAt)
    || right.id.localeCompare(left.id))
}

async function writeManualTodos(dataDirectory: string, items: ManualTodo[]) {
  const file = todosFilePath(dataDirectory)
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, items }, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = writes.then(task, task)
  writes = next.catch(() => {})
  return next
}

export function addManualTodo(dataDirectory: string, input: TodoCreate, now = Date.now()): Promise<ManualTodo> {
  const parsed = todoCreateSchema.parse(input)
  return serialized(async () => {
    const items = await readManualTodos(dataDirectory)
    const item: ManualTodo = { id: randomUUID(), title: parsed.title, createdAt: new Date(now).toISOString() }
    await writeManualTodos(dataDirectory, [item, ...items])
    return item
  })
}

export function updateManualTodo(dataDirectory: string, id: string, input: TodoUpdate): Promise<ManualTodo> {
  const parsed = todoUpdateSchema.parse(input)
  return serialized(async () => {
    const items = await readManualTodos(dataDirectory)
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw HttpError.coded(404, 'todo_missing')
    const updated = { ...items[index], title: parsed.title }
    const next = items.map((item, position) => position === index ? updated : item)
    await writeManualTodos(dataDirectory, next)
    return updated
  })
}

export function removeManualTodo(dataDirectory: string, id: string): Promise<ManualTodo> {
  return serialized(async () => {
    const items = await readManualTodos(dataDirectory)
    const removed = items.find(item => item.id === id)
    if (!removed) throw HttpError.coded(404, 'todo_missing')
    await writeManualTodos(dataDirectory, items.filter(item => item.id !== id))
    return removed
  })
}
