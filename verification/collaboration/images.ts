import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { Metadata, OutputInfo } from 'sharp'
import { collaborationDefaults } from './collaboration.ts'

export type CollaborationImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export type CollaborationImageErrorCode =
  | 'image_format' | 'image_limit' | 'image_animated' | 'image_queue_full' | 'image_timeout' | 'image_memory'

export class CollaborationImageError extends Error {
  readonly code: CollaborationImageErrorCode
  constructor(code: CollaborationImageErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export type CollaborationImageLimits = {
  maxBytes: number
  maxSide: number
  maxPixels: number
  maxConcurrent: number
  maxQueue: number
  memoryBudgetBytes: number
  timeoutMs: number
}

export const defaultCollaborationImageLimits: CollaborationImageLimits = {
  maxBytes: collaborationDefaults.imageMaxBytes,
  maxSide: collaborationDefaults.imageMaxSide,
  maxPixels: collaborationDefaults.imageMaxPixels,
  maxConcurrent: 1,
  maxQueue: 6,
  memoryBudgetBytes: 512 * 1024 * 1024,
  timeoutMs: 15_000,
}

export type InspectedImage = {
  format: CollaborationImageMime
  width: number
  height: number
  orientation?: number
  animated: boolean
}

export type NormalizedCollaborationImage = {
  mimeType: CollaborationImageMime
  data: Buffer
  bytes: number
  width: number
  height: number
  sha256: string
}

const mimeByFormat: Record<string, CollaborationImageMime> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }

function pngAnimated(input: Buffer) {
  if (input.length < 8 || input.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false
  let offset = 8
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset)
    const type = input.toString('ascii', offset + 4, offset + 8)
    if (type === 'acTL') return true
    if (type === 'IDAT' || type === 'IEND') return false
    offset += 12 + length
    if (length > input.length || offset <= 8) return false
  }
  return false
}

function webpAnimated(input: Buffer) {
  if (input.length < 12 || input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WEBP') return false
  let offset = 12
  while (offset + 8 <= input.length) {
    const type = input.toString('ascii', offset, offset + 4)
    const length = input.readUInt32LE(offset + 4)
    if (type === 'ANIM') return true
    if (type === 'VP8X' && offset + 8 < input.length && (input[offset + 8]! & 0x02)) return true
    offset += 8 + length + (length % 2)
    if (offset <= 12) return false
  }
  return false
}

function assertImageMagic(input: Buffer, format: string) {
  if (format === 'png' && input.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new CollaborationImageError('image_format', '图片格式与内容不符')
  }
  if (format === 'jpeg' && !(input.length >= 3 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff)) {
    throw new CollaborationImageError('image_format', '图片格式与内容不符')
  }
  if (format === 'webp' && !(input.length >= 12 && input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP')) {
    throw new CollaborationImageError('image_format', '图片格式与内容不符')
  }
}

export function detectImageAnimation(input: Buffer) {
  return pngAnimated(input) || webpAnimated(input)
}

export async function inspectCollaborationImage(input: Buffer, limits: CollaborationImageLimits = defaultCollaborationImageLimits): Promise<InspectedImage> {
  if (!input.length || input.length > limits.maxBytes) throw new CollaborationImageError('image_limit', '图片超过大小限制')
  let metadata: Metadata
  try {
    metadata = await sharp(input, { limitInputPixels: limits.maxPixels, failOn: 'error', sequentialRead: true }).metadata()
  } catch {
    throw new CollaborationImageError('image_format', '无法解码图片')
  }
  const mimeType = metadata.format ? mimeByFormat[metadata.format] : undefined
  if (!mimeType) throw new CollaborationImageError('image_format', '仅支持 PNG、JPEG 或 WebP')
  assertImageMagic(input, metadata.format!)
  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  if (!width || !height) throw new CollaborationImageError('image_format', '无法读取图片尺寸')
  if (width > limits.maxSide || height > limits.maxSide || width * height > limits.maxPixels) {
    throw new CollaborationImageError('image_limit', '图片尺寸超过上限')
  }
  const animated = (metadata.pages ?? 1) > 1 || detectImageAnimation(input)
  if (animated) throw new CollaborationImageError('image_animated', '暂不支持动画图片，请使用静态截图')
  return { format: mimeType, width, height, orientation: metadata.orientation, animated }
}

export type ImageRunner = (input: Buffer, inspected: InspectedImage, limits: CollaborationImageLimits) => Promise<NormalizedCollaborationImage>

async function defaultImageRunner(input: Buffer, inspected: InspectedImage, limits: CollaborationImageLimits): Promise<NormalizedCollaborationImage> {
  let pipeline = sharp(input, { limitInputPixels: limits.maxPixels, failOn: 'error', sequentialRead: true }).rotate()
  // Metadata is removed by default; all three formats write without EXIF/XMP/ICC unless explicitly requested.
  if (inspected.format === 'image/png') pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true })
  else if (inspected.format === 'image/jpeg') pipeline = pipeline.jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
  else pipeline = pipeline.webp({ quality: 90 })
  let output: { data: Buffer; info: OutputInfo }
  try {
    output = await pipeline.toBuffer({ resolveWithObject: true })
  } catch {
    throw new CollaborationImageError('image_format', '图片规范化失败')
  }
  if (output.data.length > limits.maxBytes) throw new CollaborationImageError('image_limit', '规范化后的图片超过大小限制')
  if ((output.info.width ?? 0) > limits.maxSide || (output.info.height ?? 0) > limits.maxSide
    || (output.info.width ?? 0) * (output.info.height ?? 0) > limits.maxPixels) {
    throw new CollaborationImageError('image_limit', '图片尺寸超过上限')
  }
  // Verify the normalized output is a clean still image of the expected format.
  let verified: Metadata
  try { verified = await sharp(output.data, { failOn: 'error' }).metadata() }
  catch { throw new CollaborationImageError('image_format', '规范化结果无法读取') }
  if (mimeByFormat[verified.format ?? ''] !== inspected.format) throw new CollaborationImageError('image_format', '规范化结果格式不一致')
  if ((verified.pages ?? 1) > 1) throw new CollaborationImageError('image_animated', '暂不支持动画图片')
  if (verified.exif || verified.orientation) throw new CollaborationImageError('image_format', '规范化结果仍含元数据')
  return {
    mimeType: inspected.format,
    data: output.data,
    bytes: output.data.length,
    width: output.info.width,
    height: output.info.height,
    sha256: createHash('sha256').update(output.data).digest('hex'),
  }
}

type Job = {
  input: Buffer
  inspected: InspectedImage
  estimatedBytes: number
  resolve: (value: NormalizedCollaborationImage) => void
  reject: (error: unknown) => void
  settled: boolean
  timer?: NodeJS.Timeout
}

export type ImageQueueOptions = Partial<CollaborationImageLimits> & { runner?: ImageRunner }

/**
 * Bounded image decoder. Header inspection happens before admission; decoding runs
 * with a global concurrency/memory budget and timeout so uploads cannot starve the workbench.
 */
export class CollaborationImageQueue {
  readonly limits: CollaborationImageLimits
  private readonly runner: ImageRunner
  private readonly queue: Job[] = []
  private active = 0
  private activeMemory = 0
  private peakActive = 0
  private peakMemory = 0
  private completed = 0
  private failed = 0

  constructor(options: ImageQueueOptions = {}) {
    this.limits = { ...defaultCollaborationImageLimits, ...options }
    this.runner = options.runner ?? defaultImageRunner
  }

  stats() {
    return { active: this.active, queued: this.queue.length, activeMemory: this.activeMemory, peakActive: this.peakActive, peakMemory: this.peakMemory, completed: this.completed, failed: this.failed }
  }

  async process(input: Buffer): Promise<NormalizedCollaborationImage> {
    const inspected = await inspectCollaborationImage(input, this.limits)
    const estimatedBytes = inspected.width * inspected.height * 4 * 2
    if (estimatedBytes > this.limits.memoryBudgetBytes) throw new CollaborationImageError('image_memory', '图片处理内存预算不足')
    if (this.queue.length >= this.limits.maxQueue) throw new CollaborationImageError('image_queue_full', '图片处理队列已满，请稍后重试')
    return new Promise((resolve, reject) => {
      const job: Job = { input, inspected, estimatedBytes, resolve, reject, settled: false }
      this.queue.push(job)
      this.pump()
    })
  }

  private pump() {
    while (this.active < this.limits.maxConcurrent && this.queue.length) {
      const next = this.queue[0]!
      if (this.activeMemory + next.estimatedBytes > this.limits.memoryBudgetBytes) break
      this.queue.shift()
      this.run(next)
    }
  }

  private run(job: Job) {
    this.active++
    this.activeMemory += job.estimatedBytes
    this.peakActive = Math.max(this.peakActive, this.active)
    this.peakMemory = Math.max(this.peakMemory, this.activeMemory)
    const finish = (value: NormalizedCollaborationImage | undefined, error?: unknown) => {
      if (job.settled) return
      job.settled = true
      if (job.timer) clearTimeout(job.timer)
      this.active--
      this.activeMemory -= job.estimatedBytes
      if (error) { this.failed++; job.reject(error) }
      else { this.completed++; job.resolve(value!) }
      this.pump()
    }
    job.timer = setTimeout(() => finish(undefined, new CollaborationImageError('image_timeout', '图片处理超时')), this.limits.timeoutMs)
    void this.runner(job.input, job.inspected, this.limits).then(
      value => finish(value),
      error => finish(undefined, error),
    )
  }
}

export async function normalizeCollaborationImage(input: Buffer, options: ImageQueueOptions = {}) {
  const queue = new CollaborationImageQueue({ ...options, maxConcurrent: 1, maxQueue: 1 })
  return queue.process(input)
}
