type CollaborationProvenanceKind = 'owner' | 'external' | 'unknown'

export type GoalSourceRange = { start: number; end: number; kind: CollaborationProvenanceKind }
export type ExplicitInstructionKind = 'instruction' | 'skill'
export type ExplicitArgsSource = CollaborationProvenanceKind | 'mixed'

export type ExplicitInstructionRecord = {
  id: string
  kind: ExplicitInstructionKind
  instructionId: string
  name: string
  /** UTF-16 offsets into the task goal text, same basis as inline goal images. */
  start: number
  end: number
  argsStart: number
  argsEnd: number
  configDigest: string
  argsSource: ExplicitArgsSource
  argsConfirmed?: boolean
  confirmed: boolean
}

export type SourceRangeResult =
  | { ok: true; ranges: GoalSourceRange[] }
  | { ok: false; error: string; ranges: GoalSourceRange[] }

function mergeRanges(ranges: GoalSourceRange[]) {
  const merged: GoalSourceRange[] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && last.kind === range.kind && last.end === range.start) last.end = range.end
    else merged.push({ ...range })
  }
  return merged
}

/**
 * Validates ranges and fills uncovered text as unknown. Overlaps, invalid bounds and
 * non-integer offsets are rejected instead of being guessed.
 */
export function normalizeGoalSources(textLength: number, input: readonly GoalSourceRange[] | undefined): SourceRangeResult {
  if (!Number.isInteger(textLength) || textLength < 0) return { ok: false, error: '文本长度无效', ranges: [] }
  const sorted = [...(input ?? [])].map(range => ({ ...range }))
  for (const range of sorted) {
    if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start || range.end > textLength) {
      return { ok: false, error: '来源区间越界或无效', ranges: [] }
    }
    if (!collaborationSourceKinds.has(range.kind)) return { ok: false, error: '来源类型无效', ranges: [] }
  }
  sorted.sort((left, right) => left.start - right.start || left.end - right.end)
  const ranges: GoalSourceRange[] = []
  let cursor = 0
  for (const range of sorted) {
    if (range.end === range.start) continue
    if (range.start < cursor) return { ok: false, error: '来源区间重叠', ranges: [] }
    if (range.start > cursor) ranges.push({ start: cursor, end: range.start, kind: 'unknown' })
    ranges.push(range)
    cursor = range.end
  }
  if (cursor < textLength) ranges.push({ start: cursor, end: textLength, kind: 'unknown' })
  return { ok: true, ranges: mergeRanges(ranges) }
}

const collaborationSourceKinds = new Set<CollaborationProvenanceKind>(['owner', 'external', 'unknown'])

export function normalizeOwnerExternalRanges(textLength: number, input: readonly GoalSourceRange[] | undefined): SourceRangeResult {
  const normalized = normalizeGoalSources(textLength, input)
  if (!normalized.ok) return normalized
  return normalized
}

export function sourceKindAt(ranges: readonly GoalSourceRange[], offset: number): CollaborationProvenanceKind | undefined {
  for (const range of ranges) {
    if (offset >= range.start && offset < range.end) return range.kind
    if (range.start > offset) break
  }
  return undefined
}

export function sourceKindsInRange(ranges: readonly GoalSourceRange[], start: number, end: number): Set<CollaborationProvenanceKind> {
  const kinds = new Set<CollaborationProvenanceKind>()
  if (end <= start) return kinds
  for (let cursor = start; cursor < end;) {
    const range = ranges.find(item => cursor >= item.start && cursor < item.end)
    if (!range) { kinds.add('unknown'); cursor++ ; continue }
    kinds.add(range.kind)
    cursor = Math.min(end, range.end)
  }
  return kinds
}

export function summarizeArgsSource(ranges: readonly GoalSourceRange[], start: number, end: number): ExplicitArgsSource {
  const kinds = sourceKindsInRange(ranges, start, end)
  if (!kinds.size) return 'owner'
  if (kinds.size > 1) return 'mixed'
  return [...kinds][0]!
}

export function hasUnknownSource(ranges: readonly GoalSourceRange[]) {
  return ranges.some(range => range.kind === 'unknown' && range.end > range.start)
}

export type SourceEdit = { start: number; end: number; insertLength: number; source: CollaborationProvenanceKind }

/** Maps source ranges across one replacement. New content takes the provided source kind. */
export function applySourceEdit(oldLength: number, input: readonly GoalSourceRange[], edit: SourceEdit): SourceRangeResult {
  const normalized = normalizeGoalSources(oldLength, input)
  if (!normalized.ok) return normalized
  const start = Math.max(0, Math.min(oldLength, Math.min(edit.start, edit.end)))
  const end = Math.max(start, Math.min(oldLength, Math.max(edit.start, edit.end)))
  const insertLength = Math.max(0, edit.insertLength)
  if (!Number.isInteger(insertLength)) return { ok: false, error: '插入长度无效', ranges: [] }
  const delta = insertLength - (end - start)
  const next: GoalSourceRange[] = []
  const push = (rangeStart: number, rangeEnd: number, kind: CollaborationProvenanceKind) => {
    if (rangeEnd > rangeStart) next.push({ start: rangeStart, end: rangeEnd, kind })
  }
  for (const range of normalized.ranges) {
    if (range.end <= start) push(range.start, range.end, range.kind)
    else if (range.start >= end) push(range.start + delta, range.end + delta, range.kind)
    else {
      if (range.start < start) push(range.start, start, range.kind)
      if (range.end > end) push(start + insertLength, range.end + delta, range.kind)
    }
  }
  if (insertLength) push(start, start + insertLength, edit.source)
  next.sort((left, right) => left.start - right.start)
  return normalizeGoalSources(oldLength + delta, next)
}

export type ExplicitRecordEditResult =
  | { record: ExplicitInstructionRecord; needsConfirmation: boolean }
  | { record: undefined; reason: string }

/** Client-side helper; the server still validates edits against the saved task. */
export function mapExplicitRecordOnEdit(record: ExplicitInstructionRecord, edit: SourceEdit): ExplicitRecordEditResult {
  const start = Math.min(edit.start, edit.end)
  const end = Math.max(edit.start, edit.end)
  const insertLength = Math.max(0, edit.insertLength)
  const delta = insertLength - (end - start)
  const shifts = (offset: number) => offset < start ? offset : offset >= end ? offset + delta : offset + insertLength
  // Any change touching the command token itself revokes the explicit confirmation.
  if (start < record.end && end > record.start || (start === end && start > record.start && start < record.end)
    || (start === end && start === record.end && insertLength > 0 && edit.source !== 'owner')) {
    return { record: undefined, reason: '显式指令文本已被修改' }
  }
  if (start < record.start || end <= record.start) {
    const shift = start <= record.start && end <= record.start ? delta : 0
    const moved = { start: record.start + shift, end: record.end + shift, argsStart: record.argsStart + shift, argsEnd: record.argsEnd + shift }
    if (moved.start < 0 || moved.argsStart < 0 || moved.argsEnd < moved.argsStart) return { record: undefined, reason: '区间无效' }
    return { record: { ...record, ...moved }, needsConfirmation: false }
  }
  // Changes inside the argument range: owner edits preserve intent; external/unknown content needs re-confirmation.
  const intersectsArgs = start < record.argsEnd && end > record.argsStart
    || (start === end && start > record.argsStart && start < record.argsEnd)
    || (start === end && start === record.argsEnd && insertLength > 0)
  if (intersectsArgs) {
    const argsStart = record.argsStart
    const argsEnd = record.argsEnd + delta
    if (argsEnd < argsStart || argsStart < record.end) return { record: undefined, reason: '参数区间无效' }
    const needsConfirmation = edit.source !== 'owner'
    return { record: { ...record, argsEnd, argsSource: needsConfirmation ? 'unknown' : record.argsSource }, needsConfirmation }
  }
  // Edits between the command token and its arguments shift arguments.
  const movedStart = shifts(record.argsStart)
  const movedEnd = shifts(record.argsEnd)
  if (movedStart < record.end || movedEnd < movedStart) return { record: undefined, reason: '区间无效' }
  return { record: { ...record, argsStart: movedStart, argsEnd: movedEnd }, needsConfirmation: false }
}

export function remapText(before:string, after:string, ranges:readonly GoalSourceRange[], source:CollaborationProvenanceKind='unknown'){
  let left=0, right=0
  while(left<before.length && left<after.length && before[left]===after[left])left++
  while(right<before.length-left && right<after.length-left && before[before.length-1-right]===after[after.length-1-right])right++
  return applySourceEdit(before.length,ranges,{start:left,end:before.length-right,insertLength:after.length-left-right,source}).ranges
}
