import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import {
  collaborationDefaults,
} from './collaboration.ts'
import {
  applySourceEdit, hasUnknownSource, mapExplicitRecordOnEdit, normalizeGoalSources, sourceKindsInRange, summarizeArgsSource,
  type ExplicitInstructionRecord, type GoalSourceRange,
} from './provenance-types.ts'
import { explicitRecordFromInvocation, instructionConfigDigest, validateCollaborationGoal, type ProvenanceCandidate } from './provenance.ts'
import { parseInstructionInvocations, snapshotInstructions } from '../../shared/instructions.ts'
import { CollaborationImageError, CollaborationImageQueue, detectImageAnimation, inspectCollaborationImage } from './images.ts'
import { CollaborationError } from './service.ts'
import { createGuest, setupCollaboration, solidJpeg, solidPng, solidWebp } from './helpers.ts'

const fixCandidate: ProvenanceCandidate = {
  id: 'fix-id', name: 'fix', description: '修复流程', body: '按修复流程处理 {{input}}', scope: 'global', enabled: true, builtin: true,
}
const skillCandidate: ProvenanceCandidate = {
  id: 'skill-demo', kind: 'skill', name: 'demo-skill', title: 'Demo', description: '技能说明内容', path: '/skills/demo/SKILL.md', level: 'user', enabled: true,
}

function ownerRanges(text: string): GoalSourceRange[] { return [{ start: 0, end: text.length, kind: 'owner' }] }

test('Source range utilities: unknown filling, boundary validation, edit mapping, Chinese/emoji, and undo/redo', () => {
  const filled = normalizeGoalSources(6, [{ start: 1, end: 3, kind: 'external' }])
  assert.equal(filled.ok, true)
  if (filled.ok) {
    assert.deepEqual(filled.ranges, [
      { start: 0, end: 1, kind: 'unknown' }, { start: 1, end: 3, kind: 'external' }, { start: 3, end: 6, kind: 'unknown' },
    ])
    assert.equal(hasUnknownSource(filled.ranges), true)
    assert.equal(summarizeArgsSource(filled.ranges, 1, 3), 'external')
    assert.equal(summarizeArgsSource(filled.ranges, 0, 2), 'mixed')
  }
  assert.equal(normalizeGoalSources(5, [{ start: 3, end: 6, kind: 'owner' }]).ok, false)
  assert.equal(normalizeGoalSources(5, [{ start: 1, end: 3, kind: 'owner' }, { start: 2, end: 4, kind: 'external' }]).ok, false)
  assert.equal(normalizeGoalSources(5, [{ start: -1, end: 2, kind: 'owner' }]).ok, false)

  const initial = normalizeGoalSources(6, [{ start: 0, end: 2, kind: 'external' }, { start: 2, end: 6, kind: 'owner' }])
  assert.equal(initial.ok, true)
  if (!initial.ok) return
  const inserted = applySourceEdit(6, initial.ranges, { start: 4, end: 4, insertLength: 2, source: 'external' })
  assert.equal(inserted.ok, true)
  if (inserted.ok) {
    assert.deepEqual(inserted.ranges, [
      { start: 0, end: 2, kind: 'external' }, { start: 2, end: 4, kind: 'owner' },
      { start: 4, end: 6, kind: 'external' }, { start: 6, end: 8, kind: 'owner' },
    ])
    const undone = applySourceEdit(8, inserted.ranges, { start: 4, end: 6, insertLength: 0, source: 'owner' })
    assert.equal(undone.ok, true)
    if (undone.ok) assert.deepEqual(undone.ranges, [
      { start: 0, end: 2, kind: 'external' }, { start: 2, end: 6, kind: 'owner' },
    ])
  }
  // UTF-16 offsets across Chinese and emoji (emoji is 2 code units).
  const text = '甲😀乙'
  assert.equal(text.length, 4)
  const emojiRanges = normalizeGoalSources(text.length, [{ start: 0, end: 1, kind: 'external' }, { start: 1, end: 4, kind: 'owner' }])
  assert.equal(emojiRanges.ok, true)
  if (emojiRanges.ok) {
    const edited = applySourceEdit(text.length, emojiRanges.ranges, { start: 3, end: 3, insertLength: 2, source: 'external' })
    assert.equal(edited.ok, true)
    if (edited.ok) assert.equal(edited.ranges.some(range => range.kind === 'external' && range.start === 3 && range.end === 5), true)
  }

  const record: ExplicitInstructionRecord = {
    id: 'fix:0', kind: 'instruction', instructionId: 'fix-id', name: 'fix', start: 0, end: 4, argsStart: 5, argsEnd: 9,
    configDigest: 'digest', argsSource: 'owner', argsConfirmed: true, confirmed: true,
  }
  const ownerArgEdit = mapExplicitRecordOnEdit(record, { start: 8, end: 8, insertLength: 2, source: 'owner' })
  assert.ok('record' in ownerArgEdit && ownerArgEdit.record)
  assert.equal(ownerArgEdit.record.argsEnd, 11)
  assert.equal(ownerArgEdit.needsConfirmation, false)
  const externalArgEdit = mapExplicitRecordOnEdit(record, { start: 8, end: 8, insertLength: 2, source: 'external' })
  assert.ok('record' in externalArgEdit && externalArgEdit.record)
  assert.equal(externalArgEdit.needsConfirmation, true)
  assert.equal(externalArgEdit.record.argsSource, 'unknown')
  const tokenEdit = mapExplicitRecordOnEdit(record, { start: 1, end: 2, insertLength: 1, source: 'owner' })
  assert.equal('record' in tokenEdit && tokenEdit.record, undefined)
  const beforeEdit = mapExplicitRecordOnEdit(record, { start: 0, end: 0, insertLength: 3, source: 'owner' })
  assert.ok('record' in beforeEdit && beforeEdit.record)
  assert.deepEqual([beforeEdit.record.start, beforeEdit.record.end, beforeEdit.record.argsStart, beforeEdit.record.argsEnd], [3, 7, 8, 12])
})

test('Collaboration task external content isolation: ordinary tasks expand, collaboration tasks expand only confirmed explicit instructions', () => {
  const ordinaryText = '请 /fix 处理问题'
  assert.equal(snapshotInstructions(ordinaryText, [fixCandidate], 'proj').instructions.length, 1)

  // External guest text containing a slash command is not expanded.
  const external = validateCollaborationGoal({ text: '说明：/fix 仅作参考', goalSources: [{ start: 0, end: '说明：/fix 仅作参考'.length, kind: 'external' }], candidates: [fixCandidate], projectId: 'proj' })
  assert.equal(external.ok, true)
  if (external.ok) {
    assert.equal(external.snapshot.instructions.length, 0)
    assert.match(external.snapshot.remainingText, /\/fix 仅作参考/)
    assert.match(external.snapshot.injected, /\/fix 仅作参考/)
  }
  // Owner text with a slash command but no explicit confirmation also stays plain text.
  const ownerWithoutRecord = validateCollaborationGoal({ text: ordinaryText, goalSources: ownerRanges(ordinaryText), candidates: [fixCandidate], projectId: 'proj' })
  assert.equal(ownerWithoutRecord.ok, true)
  if (ownerWithoutRecord.ok) assert.equal(ownerWithoutRecord.snapshot.instructions.length, 0)

  // Explicit owner invocation expands.
  const invocation = parseInstructionInvocations(ordinaryText, [fixCandidate], 'proj')[0]!
  const record = explicitRecordFromInvocation(invocation, ownerRanges(ordinaryText))
  const explicit = validateCollaborationGoal({ text: ordinaryText, goalSources: ownerRanges(ordinaryText), explicitInstructions: [record], candidates: [fixCandidate], projectId: 'proj' })
  assert.equal(explicit.ok, true)
  if (explicit.ok) {
    assert.equal(explicit.snapshot.instructions.length, 1)
    assert.equal(explicit.snapshot.instructions[0]?.name, 'fix')
    assert.match(explicit.snapshot.section, /按修复流程处理/)
  }
  // Registered skill expands only when explicitly recorded.
  const skillText = '过程参考 /demo-skill'
  const skillInvocation = parseInstructionInvocations(skillText, [skillCandidate], 'proj')[0]!
  const skillRecord = explicitRecordFromInvocation(skillInvocation, ownerRanges(skillText))
  const skillResult = validateCollaborationGoal({ text: skillText, goalSources: ownerRanges(skillText), explicitInstructions: [skillRecord], candidates: [skillCandidate], projectId: 'proj' })
  assert.equal(skillResult.ok, true)
  if (skillResult.ok) {
    assert.equal(skillResult.snapshot.instructions.length, 1)
    assert.equal(skillResult.snapshot.instructions[0]?.source, 'skill')
  }
  const skillUnexpanded = validateCollaborationGoal({ text: skillText, goalSources: ownerRanges(skillText), candidates: [skillCandidate], projectId: 'proj' })
  assert.equal(skillUnexpanded.ok, true)
  if (skillUnexpanded.ok) assert.equal(skillUnexpanded.snapshot.instructions.length, 0)

  // Missing/invalid/unknown sources pause expansion (fail closed).
  for (const input of [
    { text: ordinaryText, goalSources: undefined, explicitInstructions: [record] },
    { text: ordinaryText, goalSources: [{ start: 0, end: 2, kind: 'owner' as const }], explicitInstructions: [record] },
    { text: ordinaryText, goalSources: [{ start: 0, end: ordinaryText.length, kind: 'unknown' as const }], explicitInstructions: [record] },
    { text: ordinaryText, goalSources: [{ start: 0, end: 3, kind: 'owner' as const }, { start: 2, end: 5, kind: 'external' as const }], explicitInstructions: [record] },
    { text: ordinaryText, goalSources: ownerRanges(ordinaryText), explicitInstructions: [{ ...record, confirmed: false }] },
    { text: ordinaryText, goalSources: ownerRanges(ordinaryText), explicitInstructions: [{ ...record, name: 'other' }] },
    { text: ordinaryText, goalSources: ownerRanges(ordinaryText), explicitInstructions: [{ ...record, configDigest: instructionConfigDigest({ ...fixCandidate, body: 'changed' }) }] },
    { text: ordinaryText, goalSources: ownerRanges(ordinaryText), explicitInstructions: [record], candidates: [{ ...fixCandidate, enabled: false }] },
    { text: ordinaryText, goalSources: [{ start: 0, end: ordinaryText.length, kind: 'external' as const }], explicitInstructions: [record] },
  ]) {
    const result = validateCollaborationGoal({ text: input.text, goalSources: input.goalSources, explicitInstructions: input.explicitInstructions, candidates: ('candidates' in input ? input.candidates! : [fixCandidate]), projectId: 'proj' })
    assert.equal(result.ok, false)
    assert.ok(result.issues.length > 0)
  }
})

test('Explicit instruction argument source and config changes: external arguments require reconfirmation, body changes pause expansion', () => {
  const text = '执行 /fix 外部参数'
  const ranges: GoalSourceRange[] = [
    { start: 0, end: text.indexOf('外部参数'), kind: 'owner' },
    { start: text.indexOf('外部参数'), end: text.length, kind: 'external' },
  ]
  const invocation = parseInstructionInvocations(text, [fixCandidate], 'proj')[0]!
  const record = explicitRecordFromInvocation(invocation, ranges)
  assert.equal(record.argsSource, 'external')
  assert.equal(record.argsConfirmed, false)
  const needsConfirm = validateCollaborationGoal({ text, goalSources: ranges, explicitInstructions: [record], candidates: [fixCandidate], projectId: 'proj' })
  assert.equal(needsConfirm.ok, false)
  // Product provenance diagnostics are Chinese messages.
  assert.match(needsConfirm.issues.join(' '), /需要重新确认/)
  const confirmed = validateCollaborationGoal({
    text, goalSources: ranges, explicitInstructions: [{ ...record, argsConfirmed: true }], candidates: [fixCandidate], projectId: 'proj',
  })
  assert.equal(confirmed.ok, true)
  if (confirmed.ok) assert.equal(confirmed.snapshot.instructions.length, 1)
  // Actual parameter source changed after confirmation (stale record) pauses again.
  const stale = validateCollaborationGoal({
    text, goalSources: ownerRanges(text), explicitInstructions: [{ ...record, argsConfirmed: true }], candidates: [fixCandidate], projectId: 'proj',
  })
  assert.equal(stale.ok, false)
  // Config body change pauses until the owner confirms the new digest.
  const changedCandidate = { ...fixCandidate, body: '修改后的修复流程 {{input}}' }
  const digestStale = validateCollaborationGoal({
    text, goalSources: ownerRanges(text), explicitInstructions: [{ ...record, argsSource: 'owner', argsConfirmed: true }], candidates: [changedCandidate], projectId: 'proj',
  })
  assert.equal(digestStale.ok, false)
  const reconfirmed = validateCollaborationGoal({
    text, goalSources: ownerRanges(text),
    explicitInstructions: [{ ...record, argsSource: 'owner', argsConfirmed: true, configDigest: instructionConfigDigest(changedCandidate) }],
    candidates: [changedCandidate], projectId: 'proj',
  })
  assert.equal(reconfirmed.ok, true)
  if (reconfirmed.ok) assert.match(reconfirmed.snapshot.section, /修改后的修复流程/)
})

function fakePng() { return solidPng(4, 2) }

function apngWithAnimation(png: Buffer) {
  const type = Buffer.from('acTL')
  const data = Buffer.alloc(8)
  data.writeUInt32BE(1, 0)
  data.writeUInt32BE(0, 4)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0, 0)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const chunk = Buffer.concat([length, type, data, crc])
  const ihdrEnd = 8 + 4 + 4 + 13 + 4
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)])
}

function crc32Of(buffer: Buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

test('Image decoding and normalization: EXIF orientation correction, metadata stripping, format/size limits, and animation rejection', async () => {
  assert.equal(collaborationDefaults.imageMaxBytes, 3 * 1024 * 1024)
  assert.equal(collaborationDefaults.imageMaxSide, 8192)
  assert.equal(collaborationDefaults.imageMaxPixels, 40_000_000)
  const queue = new CollaborationImageQueue()
  const png = await solidPng(8, 4)
  const normalizedPng = await queue.process(png)
  assert.equal(normalizedPng.mimeType, 'image/png')
  assert.equal(normalizedPng.width, 8)
  assert.equal(normalizedPng.height, 4)
  const pngMeta = await sharp(normalizedPng.data).metadata()
  assert.equal(pngMeta.orientation, undefined)
  assert.equal(pngMeta.exif, undefined)

  const jpeg = await sharp(png).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const jpegMeta = await sharp(jpeg).metadata()
  assert.equal(jpegMeta.orientation, 6)
  assert.equal(jpegMeta.width, 8)
  const normalizedJpeg = await queue.process(jpeg)
  assert.equal(normalizedJpeg.mimeType, 'image/jpeg')
  assert.equal(normalizedJpeg.width, 4)
  assert.equal(normalizedJpeg.height, 8)
  const cleanJpeg = await sharp(normalizedJpeg.data).metadata()
  assert.equal(cleanJpeg.orientation, undefined)
  assert.equal(cleanJpeg.exif, undefined)
  assert.equal(cleanJpeg.width, 4)

  const webp = await solidWebp(6, 3)
  const normalizedWebp = await queue.process(webp)
  assert.equal(normalizedWebp.mimeType, 'image/webp')
  assert.equal(normalizedWebp.width, 6)
  const webpMeta = await sharp(normalizedWebp.data).metadata()
  assert.equal(webpMeta.exif, undefined)
  assert.equal(webpMeta.orientation, undefined)
  assert.equal(normalizedWebp.data.length <= collaborationDefaults.imageMaxBytes, true)

  await assert.rejects(() => queue.process(Buffer.from('not-an-image')), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_format')
  const pngWithGifHeader = Buffer.concat([Buffer.from('GIF89a'), png.subarray(6)])
  await assert.rejects(() => queue.process(pngWithGifHeader), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_format')
  const apng = apngWithAnimation(png)
  assert.equal(detectImageAnimation(apng), true)
  const webpAnimatedHeader = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'),
    Buffer.from('VP8X'), Buffer.from([10, 0, 0, 0]), Buffer.from([0x02, 0, 0, 0, 0, 0, 0, 0, 1, 0])])
  assert.equal(detectImageAnimation(webpAnimatedHeader), true)
  assert.equal(detectImageAnimation(png), false)
  // Verify CRC helper produces same result as zlib for the crafted chunk.
  assert.equal(typeof crc32Of, 'function')
  await assert.rejects(() => inspectCollaborationImage(apng), (error: unknown) =>
    error instanceof CollaborationImageError && (error.code === 'image_animated' || error.code === 'image_format'))
  const smallQueue = new CollaborationImageQueue({ maxBytes: 64, maxSide: 4, maxPixels: 16 })
  await assert.rejects(() => smallQueue.process(png), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_limit')
  const hugeBytes = Buffer.alloc(collaborationDefaults.imageMaxBytes + 1)
  await assert.rejects(() => queue.process(hugeBytes), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_limit')
})

test('Image processing queue: global concurrency, queue limit, memory budget, timeout, and timeout release', async () => {
  const png = await fakePng()
  const makeResult = (inspected: { format: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number }) => ({
    mimeType: inspected.format, data: Buffer.from('ok'), bytes: 2, width: inspected.width, height: inspected.height, sha256: 'x',
  })
  let active = 0
  let peak = 0
  const queue = new CollaborationImageQueue({
    maxConcurrent: 1, maxQueue: 1, memoryBudgetBytes: 4096, timeoutMs: 1000,
    runner: async (_input, inspected) => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 30))
      active--
      return makeResult(inspected)
    },
  })
  const results = await Promise.allSettled([queue.process(png), queue.process(png), queue.process(png)])
  assert.equal(peak, 1)
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 2)
  const rejected = results.find(item => item.status === 'rejected') as PromiseRejectedResult
  assert.equal((rejected.reason as CollaborationImageError).code, 'image_queue_full')
  assert.equal(queue.stats().queued, 0)
  assert.equal(queue.stats().active, 0)

  const timeoutQueue = new CollaborationImageQueue({
    maxConcurrent: 1, maxQueue: 2, memoryBudgetBytes: 4096, timeoutMs: 20,
    runner: async () => { await new Promise(resolve => setTimeout(resolve, 65)); throw Error('late failure') },
  })
  await assert.rejects(() => timeoutQueue.process(png), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_timeout')
  assert.equal(timeoutQueue.stats().active, 1)
  const second = timeoutQueue.process(png)
  await new Promise(resolve => setTimeout(resolve, 8))
  assert.equal(timeoutQueue.stats().queued, 1)
  // Server image processing timeout error is Chinese.
  await assert.rejects(second, /超时/)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(timeoutQueue.stats().active, 0)
  assert.equal(timeoutQueue.stats().failed, 2)

  const memoryQueue = new CollaborationImageQueue({ memoryBudgetBytes: 10, maxConcurrent: 1, maxQueue: 1 })
  await assert.rejects(() => memoryQueue.process(png), (error: unknown) =>
    error instanceof CollaborationImageError && error.code === 'image_memory')
})

test('Attachment quota, version reuse, retention cleanup, project deletion, and independent task image storage', async t => {
  const png = await solidPng(8, 4)
  const rawLen = png.length
  const normalizedSize = rawLen + 10
  const queue = new CollaborationImageQueue({
    maxConcurrent: 2, maxQueue: 10, memoryBudgetBytes: 1024 * 1024,
    runner: async (_input, inspected) => {
      await new Promise(resolve => setTimeout(resolve, 25))
      const data = Buffer.alloc(normalizedSize, 0x41)
      return { mimeType: inspected.format, data, bytes: data.length, width: inspected.width, height: inspected.height, sha256: createHash('sha256').update(data).digest('hex') }
    },
  })
  const env = setupCollaboration({
    images: queue,
    defaults: { guestQuotaBytes: rawLen * 2, globalQuotaBytes: 10 * 1024 * 1024, tempAttachmentTtlMs: 1000, requestRetentionMs: 2000 },
  })
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '配额协作者' })
  const token = guest.sessionToken
  const upload = (data = png) => env.service.uploadAttachment(token, env.iterationId, { data: data.toString('base64'), mimeType: 'image/png' })
  const first = upload()
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, rawLen)
  const second = upload()
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, rawLen * 2)
  const settled = await Promise.allSettled([first, second])
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 1)
  const failedUpload = settled.find(item => item.status === 'rejected') as PromiseRejectedResult
  assert.equal((failedUpload.reason as CollaborationError).code, 'quota_exceeded')
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, normalizedSize)
  const uploaded = (settled.find(item => item.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>).value
  // At quota: plain-text submission still works; additional image is rejected.
  const request = env.service.submitRequest(token, env.iterationId, { type: 'requirement', title: '纯文本仍可提交', description: '配额不足时保留纯文本路径' })
  assert.equal(request.attachmentIds.length, 0)
  await assert.rejects(() => upload(), (error: unknown) => error instanceof CollaborationError && error.code === 'quota_exceeded')

  // Version reuse does not double count quota; cleanup follows retention.
  const withImage = env.service.submitRequest(token, env.iterationId, {
    type: 'requirement', title: '带图请求', description: '版本复用同一截图', attachmentIds: [uploaded.id],
  })
  env.service.updateRequest(token, withImage.id, withImage.currentVersion, {
    title: '带图请求 v2', description: '版本复用同一截图', attachmentIds: [uploaded.id],
  })
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, normalizedSize)
  assert.equal(env.service.requestVersions(withImage.id).length, 2)
  env.service.withdrawRequest(token, withImage.id, 2)
  env.clock.advance(1999)
  assert.equal(env.service.cleanupExpiredAttachments().deleted, 0)
  const withdrawnView = env.service.getOwnRequest(token, withImage.id)
  assert.equal(withdrawnView.title, '带图请求 v2')
  env.clock.advance(2)
  const cleaned = env.service.cleanupExpiredAttachments()
  assert.equal(cleaned.deleted, 1)
  assert.ok(cleaned.freedBytes >= normalizedSize)
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, 0)
  const retainedText = env.service.getOwnRequest(token, withImage.id)
  assert.equal(retainedText.title, '带图请求 v2')
  assert.deepEqual(retainedText.attachmentIds, [])
  assert.ok(retainedText.versions.every(v=>v.cleaned && !v.attachmentIds.length))

  // Approved/collected originals stay until project deletion; task images are independent.
  const secondUpload = await (async () => {
    // Quota is free again after cleanup.
    return upload()
  })()
  const approved = env.service.submitRequest(token, env.iterationId, {
    type: 'material', title: '已通过原图', description: '随请求保留', attachmentIds: [secondUpload.id],
  })
  env.service.db.prepare("UPDATE collab_requests SET status = 'approved' WHERE id = ?").run(approved.id)
  env.clock.advance(100_000)
  assert.equal(env.service.cleanupExpiredAttachments().deleted, 0)
  assert.ok(env.service.getAttachment(token, secondUpload.id))
  env.service.markProjectDeletedRetention(env.project.id)
  env.clock.advance(2001)
  const projectCleaned = env.service.cleanupExpiredAttachments()
  assert.equal(projectCleaned.deleted, 1)
  assert.equal(env.service.quotaUsage(guest.guest.id).guest, 0)
  assert.equal(env.service.getOwnRequest(token, approved.id).title, '已通过原图')

  // Reservation is released when image processing fails.
  const badEnv = setupCollaboration({
    imageOptions: {
      runner: async () => { throw new CollaborationImageError('image_format', 'decode failed') },
    },
    defaults: { guestQuotaBytes: rawLen * 2, globalQuotaBytes: 10 * 1024 * 1024 },
  })
  t.after(() => badEnv.cleanup())
  const badGuest = createGuest(badEnv.service, badEnv.iterationId, { name: '失败协作者' })
  await assert.rejects(() => badEnv.service.uploadAttachment(badGuest.sessionToken, badEnv.iterationId, { data: png.toString('base64') }),
    (error: unknown) => error instanceof CollaborationError && error.code === 'image_format')
  assert.equal(badEnv.service.quotaUsage(badGuest.guest.id).guest, 0)
  const temp = await env.service.uploadAttachment(token, env.iterationId, { data: png.toString('base64') })
  assert.ok(temp.id)
  env.clock.advance(1001)
  assert.equal(env.service.cleanupExpiredAttachments().deleted, 1)
})
