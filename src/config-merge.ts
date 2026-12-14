type Values = Record<string, unknown>
export type Conflict = { key: string; mine: unknown; current: unknown }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function mergeConfig(base: Values, mine: Values, current: Values) {
  const merged = { ...current }
  const conflicts: Conflict[] = []
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (same(base[key], mine[key]) || same(current[key], mine[key])) continue
    if (!same(base[key], current[key])) conflicts.push({ key, mine: mine[key], current: current[key] })
    merged[key] = mine[key]
  }
  return { merged, conflicts }
}
