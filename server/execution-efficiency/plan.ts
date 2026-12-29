import { isAbsolute, relative } from 'node:path'

type Digest = (text: string) => string
type Target = { local: boolean; key: string }
type Item = Record<string, unknown>

export function planSignature(rows: unknown, digest: Digest) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 64) return
  const values = rows.map(row => [row?.id ?? '', row?.content ?? row?.step ?? row?.title ?? row?.text, row?.status])
  if (values.some(parts => parts.some(p => typeof p !== 'string' || p.length > 512) || !parts[1].trim())) return
  return { key: digest(JSON.stringify(values)), active: values.some(([, , status]) => /^(todo_status_)?in_?progress$/i.test(status)) }
}

// Fold partial updates into a single completed call. Do not retain paths or plan content.
export function planTracker(directory: string, digest: Digest) {
  const pending = new Map<string, { plan?: ReturnType<typeof planSignature>; target?: Target }>()
  let signature = ''
  let start = 0
  let split = 0
  let previous = new Set<string>()
  let current = new Set<string>()
  function reset() {
    signature = ''
    previous.clear()
    current.clear()
  }
  function checkpoint(plan: ReturnType<typeof planSignature>, at: number) {
    const changed = !plan || plan.key !== signature
    if (changed || !plan?.active || at - start > 900_000) {
      reset()
      signature = plan?.active ? plan.key : ''
      start = split = at
    } else if (at - split >= 120_000 && current.size >= 5) {
      previous = current
      current = new Set()
      start = split
      split = at
    }
    return changed
  }
  function update(id: string, data: Item) {
    const raw = data.rawInput as Item | undefined
    const call = pending.get(id) ?? {}
    if (raw?.todos !== undefined) call.plan = planSignature(raw.todos, digest)
    const diff = Array.isArray(data.content) && data.content.length <= 32
      ? data.content.find(item => item?.type === 'diff') : undefined
    const path = diff?.path ?? raw?.path ?? (Array.isArray(data.locations) ? data.locations[0]?.path : undefined)
    if (typeof path === 'string' && path.length <= 2048 && isAbsolute(path)) {
      const rel = relative(directory, path)
      call.target = { local: !!rel && !isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel), key: digest(rel) }
    }
    pending.set(id, call)
  }
  function complete(id: string, kind: string, at: number, success: boolean) {
    const call = pending.get(id)
    pending.delete(id)
    if (!call || !success) return {}
    if ('plan' in call) return { changed: checkpoint(call.plan, at) }
    if (kind === 'edit') {
      if (!call.target || call.target.local) {
        reset()
        return { changed: true }
      }
      return {}
    }
    if (!signature || kind !== 'read' || !call.target?.local) return {}
    if (at - start > 900_000 || current.size >= 256) { reset(); return {} }
    current.add(call.target.key)
    if (!previous.size || at - start < 300_000 || at - split < 120_000) return {}
    let shared = 0
    for (const key of current) if (previous.has(key)) shared++
    const total = previous.size + current.size - shared
    if (shared >= 5 && shared * 2 >= total) return { overlap: { shared, total } }
    return {}
  }
  return { checkpoint, update, complete }
}
