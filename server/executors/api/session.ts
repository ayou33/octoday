import { apiAgentInstructions } from '../../prompts/templates.ts'
import { apiHistoryProtocol } from '../../prompts/catalog.ts'
import type { HistoryReader } from '../../project-history/service.ts'
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import type { GoalImageContent } from '../../../shared/goal-images.ts'
import type { ApiExecutor, ApiMetrics, FileChange, Interaction } from '../../../shared/contracts.ts'
import type { ApprovalMode } from '../../../shared/engines.ts'
import { apiFileLimits } from '../../../shared/prompt-optimizer.ts'
import { historyToolSchemas, isHistoryTool } from '../../../shared/project-history.ts'
import { HttpError, errorMessage } from '../../errors.ts'
import { withinDirectory } from '../../resources/index.ts'
import type { JsonObject } from '../../rpc.ts'
import { classifyPath, redact, redactText } from '../../security.ts'
import { previewText, protectedFilePath } from '../../run/file-preview.ts'
import type { EngineSession } from '../local/session.ts'
import type { EngineHooks } from '../local/types.ts'
import { anthropicModelOutputLimit, generateModelText } from './model.ts'
import type { ModelTelemetry } from './types.ts'

const pathSchema = z.string().min(1).max(1000)
const expectedHash = z.string().regex(/^[a-f0-9]{64}$/)
const readRange = { offset: z.number().int().min(0).max(apiFileLimits.fileBytes).optional(),
  limit: z.number().int().min(256).max(apiFileLimits.readBytes).optional() }
const tools = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('list_files'), path: pathSchema }),
  z.object({ tool: z.literal('read_file'), path: pathSchema, ...readRange }),
  z.object({ tool: z.literal('write_file'), path: pathSchema, content: z.string().max(apiFileLimits.writeBytes), expectedHash: expectedHash.optional() }),
  z.object({ tool: z.literal('patch_file'), path: pathSchema, startLine: z.number().int().min(1), deleteCount: z.number().int().min(0).max(120),
    content: z.string().max(apiFileLimits.patchBytes), expectedHash }),
  z.object({ tool: z.literal('list_context') }),
  z.object({ tool: z.literal('read_context'), id: z.string().min(1).max(250), path: pathSchema.optional(), page: z.number().int().positive().optional(), ...readRange }),
  ...historyToolSchemas,
])
type Tool = z.infer<typeof tools>
type WriteTool = Extract<Tool, { tool: 'write_file' | 'patch_file' }>
type Range = { offset?: number; limit?: number }
export type ReadLocalContext = (path: string) => Promise<unknown>
type ContextReader = (signal: AbortSignal, id?: string, readLocal?: ReadLocalContext, page?: number) => Promise<unknown>
type Session = Pick<EngineSession, 'sessionId' | 'start' | 'prompt' | 'canSteer' | 'steer' | 'interrupt' | 'answer' | 'setApprovalMode'>

function hash(content: Buffer) { return createHash('sha256').update(content).digest('hex') }

function decode(content: Buffer) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content) }
  catch { throw HttpError.coded(400, 'utf_required') }
}

function changePreview(before: string, after: string): NonNullable<Interaction['change']> {
  const oldLines = before.split('\n')
  const newLines = after.split('\n')
  let first = 0
  while (first < Math.min(oldLines.length, newLines.length) && oldLines[first] === newLines[first]) first++
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd-- }
  const format = (lines: string[], end: number, sign: string) => lines.slice(first, Math.min(first + 30, end)).map(line => sign + line.slice(0, 220))
  const omitted = oldEnd - first > 30 || newEnd - first > 30
  return { beforeBytes: Buffer.byteLength(before), afterBytes: Buffer.byteLength(after),
    preview: [`第 ${first + 1} 行起`, ...format(oldLines, oldEnd, '− '), ...format(newLines, newEnd, '+ '), omitted ? '… 其余变更已省略' : ''].filter(Boolean).join('\n') }
}

function patchContent(original: string, tool: Extract<Tool, { tool: 'patch_file' }>) {
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = original.slice(bom.length)
  const endings = [...text.matchAll(/\r?\n/g)]
  const starts = [0, ...endings.map(match => match.index! + match[0].length)]
  const index = tool.startLine - 1
  if (index > starts.length || index + tool.deleteCount > starts.length) throw HttpError.coded(400, 'patch_range')
  if (Buffer.byteLength(tool.content) > apiFileLimits.patchBytes) throw HttpError.coded(400, 'patch_limit')
  const start = starts[index] ?? text.length
  const end = starts[index + tool.deleteCount] ?? text.length
  const newline = endings[index]?.[0] ?? endings[index - 1]?.[0] ?? '\n'
  const prefix = text.slice(0, start)
  const suffix = text.slice(end)
  if (!tool.content) return bom + prefix + suffix
  const replacement = tool.content.replace(/\r?\n/g, newline)
  const appendBreak = index === starts.length && prefix && !prefix.endsWith('\n') ? newline : ''
  const endBreak = (suffix || (end > start && text[end - 1] === '\n')) && !replacement.endsWith('\n') ? newline : ''
  return bom + prefix + appendBreak + replacement + endBreak + suffix
}

class InvalidToolRequest extends HttpError {
  constructor(message = '模型返回了无法识别的工具请求') {
    super(502, message)
  }
}

const dsmlMarker = /<\/?｜{1,2}DSML/

function parseDsml(text: string): unknown[] {
  const wrapperStart = /^<｜{1,2}DSML｜{1,2}\s*(calls|function_calls)>\s*/
  const wrapperEnd = /^<\/｜{1,2}DSML｜{1,2}\s*(calls|function_calls)>$/
  const invokeStart = /^<｜{1,2}DSML｜{1,2}\s*invoke\s+name="([\w-]+)">\s*/
  const invokeEnd = /^<\/｜{1,2}DSML｜{1,2}\s*invoke>\s*/
  const parameter = /^<｜{1,2}DSML｜{1,2}\s*parameter\s+name="([\w-]+)"\s+string="(true|false)">([\s\S]*?)<\/｜{1,2}DSML｜{1,2}\s*parameter>\s*/
  const wrapper = wrapperStart.exec(text)
  let rest = wrapper ? text.slice(wrapper[0].length) : text
  const requests: unknown[] = []

  for (let invoke = invokeStart.exec(rest); invoke; invoke = invokeStart.exec(rest)) {
    const payload = new Map<string, unknown>([['tool', invoke[1]]])
    rest = rest.slice(invoke[0].length)
    for (let entry = parameter.exec(rest); entry; entry = parameter.exec(rest)) {
      const [, name, isString, value] = entry
      if (payload.has(name)) throw new InvalidToolRequest()
      try { payload.set(name, isString === 'true' ? value : JSON.parse(value)) }
      catch { throw new InvalidToolRequest() }
      rest = rest.slice(entry[0].length)
    }
    const end = invokeEnd.exec(rest)
    if (!end) throw new InvalidToolRequest()
    rest = rest.slice(end[0].length)
    requests.push(Object.fromEntries(payload))
  }

  // DeepSeek can omit the opening wrapper while still returning its closing tag.
  const end = wrapperEnd.exec(rest)
  if (!requests.length || (wrapper ? end?.[1] !== wrapper[1] : rest && !end)) throw new InvalidToolRequest()
  return requests
}

function toolRequests(text: string, deepseek: boolean): Tool[] {
  const body = text.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  let payload: unknown
  try { payload = JSON.parse(body) } catch { /* Ordinary answers are plain text. */ }
  let payloads: unknown[] = []
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'tool')) {
    payloads = [payload]
  } else {
    const marker = body.search(dsmlMarker)
    if (marker >= 0) {
      if (!deepseek) throw new InvalidToolRequest()
      payloads = parseDsml(body.slice(marker))
    } else if (/(?:[{,]\s*(?:"(?:tool|tool_calls|function_call)"|'tool'|tool)\s*:|<\/?tool_calls?\b)/i.test(body)) {
      throw new InvalidToolRequest()
    }
  }
  const requests = payloads.map(payload => {
    const parsed = tools.safeParse(payload)
    if (!parsed.success) throw new InvalidToolRequest('模型返回了未知工具或无效参数')
    return parsed.data
  })
  if (requests.length > 1 && requests.some(request => isHistoryTool(request.tool))) {
    throw new InvalidToolRequest('项目历史工具须单独请求')
  }
  return requests
}

export class ModelApiSession implements Session {
  readonly sessionId = randomUUID()
  readonly canSteer = false
  private abort = new AbortController()
  private signal = this.abort.signal
  private approvalMode: ApprovalMode
  private pending?: { id: string; decide: (allow: boolean) => void }
  private history: { user?: string; agent?: string; tool?: string; result?: unknown }[] = []
  private goalImages: GoalImageContent[] = []
  private config: ApiExecutor
  private key: string
  private cwd: string
  private hooks: EngineHooks
  private readContext: ContextReader
  private readHistory?: HistoryReader
  private instructions: string
  private scope: { files: boolean; excluded: string[]; dataDirectory?: string }
  private writes = new Map<string, { baseline?: string; before?: string; applied: string }>()
  private modelOutputTokens?: number
  readonly metrics: ApiMetrics

  constructor(config: ApiExecutor, key: string, cwd: string, hooks: EngineHooks, readContext: ContextReader,
    scope: { files: boolean; excluded: string[]; dataDirectory?: string }, instructions = apiAgentInstructions(undefined, { files: scope.files, readOnly: config.mode !== 'agent' }),
    readHistory?: HistoryReader) {
    this.config = config
    this.key = key
    this.cwd = cwd
    this.hooks = hooks
    this.readContext = readContext
    this.readHistory = readHistory
    this.instructions = readHistory ? `${instructions}\n${apiHistoryProtocol}` : instructions
    this.scope = scope
    this.approvalMode = config.approvalMode ?? 'manual'
    this.metrics = { rounds: 0, elapsedMs: 0, measuredRounds: 0, executionLimits: config.executionLimits ?? {} }
  }

  private recordUsage(usage: ModelTelemetry) {
    if (usage.totalTokens === undefined && usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
      usage.totalTokens = usage.inputTokens + usage.outputTokens
    }
    this.metrics.elapsedMs += usage.elapsedMs
    const fields = ['inputTokens', 'outputTokens', 'totalTokens'] as const
    if (fields.some(field => usage[field] !== undefined)) this.metrics.measuredRounds++
    for (const field of fields) if (usage[field] !== undefined) this.metrics[field] = (this.metrics[field] ?? 0) + usage[field]
    this.hooks.emit('system', 'API 调用统计', { text: `第 ${this.metrics.rounds} 轮 · ${usage.elapsedMs} ms${usage.totalTokens !== undefined ? ` · ${usage.totalTokens} tokens` : ''}` })
  }

  async start(signal: AbortSignal, resumeId?: string) {
    if (resumeId) throw HttpError.coded(400, 'provider_handoff')
    this.signal = AbortSignal.any([signal, this.abort.signal])
    this.signal.throwIfAborted()
  }

  async prompt(text: string, images?: GoalImageContent[]) {
    if (images) this.goalImages = images
    this.history.push({ user: text })
    const { rounds, totalTokens, inputChars, outputTokens } = this.config.executionLimits ?? {}
    let invalidRequest: InvalidToolRequest | undefined
    let pendingHistory: Tool | undefined
    for (;;) {
      this.signal.throwIfAborted()
      const reached = rounds !== undefined && this.metrics.rounds >= rounds ? `API 执行已达到 ${rounds} 轮上限`
        : totalTokens !== undefined && (this.metrics.totalTokens ?? 0) >= totalTokens ? `API 执行已达到 ${totalTokens} tokens 的累计预算`
          : undefined
      if (reached) throw new HttpError(502, invalidRequest ? `${invalidRequest.message}，${reached}，无法重新发送` : reached)
      const preserve = Math.max(1, this.history.length - 5)
      for (let i = 1; i < preserve; i++) {
        const item = this.history[i]
        if (item.result && JSON.stringify(item.result).length > 600) {
          this.history[i] = { tool: item.tool, result: { note: '较早的工具正文已缩减，可按需重新读取' } }
        }
      }
      // Authorize at delivery and never cache a history page for replay on later rounds.
      const history = pendingHistory ? [...this.history, this.historyResult(pendingHistory)] : this.history
      pendingHistory = undefined
      const input = history.length === 1 ? text : JSON.stringify({ history })
      if (inputChars !== undefined && input.length > inputChars) {
        throw HttpError.coded(400, 'input_limit', { limit: inputChars })
      }
      if (outputTokens === undefined && this.config.provider === 'anthropic') {
        this.modelOutputTokens ??= await anthropicModelOutputLimit(this.config, this.key, this.signal)
      }
      const messageId = randomUUID()
      let buffered = ''
      let streaming = false
      let toolCandidate = false
      this.metrics.rounds++
      const start = performance.now()
      let usage: ModelTelemetry | undefined
      const response = await generateModelText(this.config, this.key, input, this.instructions, {
        signal: this.signal, tokens: outputTokens ?? this.modelOutputTokens ?? null,
        images: this.goalImages, onUsage: measured => { usage = measured },
        onText: delta => {
          if (toolCandidate) return
          if (!streaming) {
            buffered += delta
            const prefix = buffered.trimStart().charAt(0)
            if (!prefix) return
            toolCandidate = prefix === '{' || prefix === '`'
            if (toolCandidate) return
            streaming = true
            delta = buffered
          }
          this.hooks.emit('agent_text', 'api/delta', { id: messageId, text: delta })
        },
      }).finally(() => this.recordUsage(usage ?? { elapsedMs: Math.round(performance.now() - start) }))
      let requests: Tool[]
      try {
        requests = toolRequests(response, this.config.provider === 'deepseek')
      } catch (error) {
        if (!(error instanceof InvalidToolRequest) || invalidRequest) throw error
        invalidRequest = error
        this.hooks.emit('system', '工具请求格式错误', { text: `${error.message}，正在请模型重新发送` })
        this.history.push({ agent: response }, { result: { error: `${error.message}。上一轮工具请求均未执行。请纠正工具名称和参数，一次只重发一个完整的 JSON 对象，例如 {"tool":"list_context"}。只输出 JSON，等待工作台返回真实结果后再继续。` } })
        continue
      }
      if (!requests.length) {
        if (invalidRequest) throw invalidRequest
        this.history.push({ agent: response })
        this.hooks.emit('agent_text', 'api/answer', { id: messageId, text: response, replace: true })
        return response
      }
      invalidRequest = undefined
      for (const tool of requests) {
        if (isHistoryTool(tool.tool)) pendingHistory = tool
        else await this.executeTool(tool)
      }
    }
  }

  private historyResult(tool: Tool) {
    const id = randomUUID()
    const title = tool.tool
    this.hooks.emit('agent_item', 'tool_call', { id, title, status: 'in_progress' })
    try {
      this.signal.throwIfAborted()
      if (!this.readHistory) throw new HttpError(403, '项目历史读取不可用')
      const result = redact(this.readHistory(tool))
      this.hooks.emit('agent_item', 'tool_call_update', { id, title, status: 'completed' })
      return { tool: title, result }
    } catch (error) {
      this.signal.throwIfAborted()
      const message = error instanceof HttpError ? redactText(error.message) : '项目历史读取失败'
      this.hooks.emit('agent_item', 'tool_call_update', { id, title, status: 'failed', error: message })
      return { tool: title, result: { error: message } }
    }
  }

  private async executeTool(tool: Tool) {
    this.signal.throwIfAborted()
    const target = 'path' in tool ? tool.path : 'id' in tool ? tool.id : ''
    const title = `${tool.tool} ${target}`.trim()
    const id = randomUUID()
    this.hooks.emit('agent_item', 'tool_call', { id, title, status: 'in_progress' })
    try {
      const result = await this.runTool(tool)
      this.history.push({ tool: redactText(title), result: redact(result) })
      this.hooks.emit('agent_item', 'tool_call_update', { id, title, status: 'completed' })
    } catch (error) {
      this.signal.throwIfAborted()
      const message = errorMessage(error)
      this.history.push({ tool: redactText(title), result: { error: redactText(message) } })
      this.hooks.emit('agent_item', 'tool_call_update', { id, title, status: 'failed', error: message })
    }
  }

  async steer() { return false }
  async interrupt() {
    this.abort.abort()
    this.pending?.decide(false)
  }
  close() { return this.interrupt() }

  answer(id: string, data: JsonObject) {
    if (this.pending?.id !== id) throw HttpError.coded(409, 'request_expired')
    if (data.choice !== 'allow' && data.choice !== 'deny') throw HttpError.coded(400, 'approval_invalid')
    this.pending.decide(data.choice === 'allow')
  }

  setApprovalMode(mode: ApprovalMode) {
    this.approvalMode = mode
    if (mode !== 'manual') this.pending?.decide(mode === 'auto-approve')
  }

  private async permit(path: string, replacing: boolean, change: Interaction['change']) {
    if (this.approvalMode !== 'manual') {
      const allow = this.approvalMode === 'auto-approve'
      this.hooks.emit('system', allow ? '自动允许授权' : '自动拒绝授权', {
        text: path, detail: replacing ? '更新项目文件' : '创建项目文件', fields: [{ label: '路径', value: path, code: true }],
      })
      return allow
    }
    const id = randomUUID()
    const request = Promise.withResolvers<boolean>()
    this.pending = { id, decide: request.resolve }
    this.hooks.request({ id, type: 'approval', title: 'API 文件写入请求', detail: replacing ? '更新项目文件' : '创建项目文件',
      change,
      fields: [{ label: '路径', value: path, code: true }],
      choices: [{ id: 'allow', label: '本次允许' }, { id: 'deny', label: '拒绝' }] })
    try { return await request.promise }
    finally { this.pending = undefined; this.hooks.resolved(id) }
  }

  private target(path: string, root = this.cwd) {
    const parts = path.replaceAll('\\', '/').split('/')
    if (path === '.') return root
    if (isAbsolute(path) || parts.some(part => !part || /[<>:"|?*\x00-\x1f]/.test(part) || /[ .]$/.test(part)
      || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)) || protectedFilePath(path)) {
      throw HttpError.coded(400, 'relative_path')
    }
    return resolve(root, path)
  }

  private async inside(path: string, root = this.cwd) {
    const actual = await realpath(path)
    if (!withinDirectory(root, actual) || protectedFilePath(relative(root, actual)) || this.excluded(actual)) throw HttpError.coded(403, 'path_inaccessible')
    return actual
  }

  private excluded(path: string) {
    return classifyPath(path, this.scope.dataDirectory) !== 'ordinary' || this.scope.excluded.some(root => withinDirectory(root, path))
  }

  private async fileBytes(path: string, signal = this.signal) {
    signal.throwIfAborted()
    const file = await open(path, 'r')
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > apiFileLimits.fileBytes) throw HttpError.coded(400, 'text_limit')
      const buffer = Buffer.alloc(info.size + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      if (bytesRead !== info.size) throw HttpError.coded(409, 'read_changed')
      const result = buffer.subarray(0, bytesRead)
      if (result.includes(0)) throw HttpError.coded(400, 'utf_required')
      return result
    } finally { await file.close() }
  }

  private async readText(path: string, { offset = 0, limit = apiFileLimits.readBytes }: Range) {
    const buffer = await this.fileBytes(path)
    if (offset > buffer.length || (buffer[offset] & 0xc0) === 0x80) throw HttpError.coded(400, 'offset_invalid')
    let end = Math.min(buffer.length, offset + limit)
    while ((buffer[end] & 0xc0) === 0x80) end--
    return { content: decode(buffer.subarray(offset, end)), hash: hash(buffer), bytes: buffer.length, offset,
      startLine: 1 + buffer.subarray(0, offset).reduce((count, byte) => count + Number(byte === 10), 0),
      nextOffset: end < buffer.length ? end : undefined }
  }

  private async writeText(tool: WriteTool) {
    if (this.config.mode !== 'agent') throw HttpError.coded(403, 'readonly_mode')
    if (Buffer.byteLength(tool.content) > apiFileLimits.writeBytes || tool.content.includes('\0')) throw HttpError.coded(400, 'write_limit')
    const requested = this.target(tool.path)
    const parent = await this.inside(dirname(requested))
    const target = join(parent, basename(requested))
    if (this.excluded(requested) || this.excluded(target)) throw HttpError.coded(403, 'path_inaccessible')
    const check = async () => {
      this.signal.throwIfAborted()
      if (await this.inside(dirname(requested)) !== parent) throw HttpError.coded(409, 'file_directory_changed')
      const info = await lstat(target, { throwIfNoEntry: false })
      if (!info && !tool.expectedHash) return undefined
      if (!info?.isFile() || !tool.expectedHash) throw HttpError.coded(409, 'file_changed')
      const buffer = await this.fileBytes(await this.inside(target))
      if (hash(buffer) !== tool.expectedHash) throw HttpError.coded(409, 'file_changed')
      return { mode: info.mode, content: decode(buffer) }
    }
    const before = await check()
    const content = tool.tool === 'patch_file' ? patchContent(before!.content, tool) : tool.content
    if (Buffer.byteLength(content) > apiFileLimits.fileBytes) throw HttpError.coded(400, 'patch_file_limit')
    if (before && before.content === content) return { path: tool.path, written: false, unchanged: true }
    if (!await this.permit(tool.path, !!before, changePreview(before?.content ?? '', content))) {
      this.hooks.emit('system', '写入授权已拒绝', { text: `${tool.path} 未写入，模型可继续处理其余操作` })
      throw HttpError.coded(403, 'write_denied')
    }
    await check()
    const temporary = join(parent, `.octoday-write-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', before ? before.mode & 0o777 : 0o666)
    try {
      try { await file.writeFile(content, { signal: this.signal }) }
      finally { await file.close() }
      await check()
      this.signal.throwIfAborted()
      if (before) await rename(temporary, target)
      else await link(temporary, target)
    } finally { await rm(temporary, { force: true }) }
    const applied = hash(Buffer.from(content))
    const previous = this.writes.get(target)
    this.writes.set(target, { baseline: previous ? previous.baseline : tool.expectedHash,
      before: previous ? previous.before : previewText(tool.path, Buffer.from(before?.content ?? '')), applied })
    return { path: tool.path, written: true }
  }

  async verifiedChanges(signal = this.signal) {
    const changes: { file: FileChange; before?: string; after?: string }[] = []
    for (const [path, { baseline, before, applied }] of this.writes) {
      if (baseline === applied) continue
      try {
        const bytes = await this.fileBytes(await this.inside(path), signal)
        if (hash(bytes) === applied) {
          const name = relative(this.cwd, path).replaceAll('\\', '/')
          changes.push({ file: { path: name, kind: baseline ? 'modified' : 'added' }, before, after: previewText(name, bytes) })
        }
      } catch { signal.throwIfAborted() }
    }
    return changes
  }

  private async list(path: string) {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter(entry => !protectedFilePath(entry.name) && !this.excluded(join(path, entry.name)) && (entry.isFile() || entry.isDirectory()))
      .slice(0, 150).map(entry => ({ name: entry.name, directory: entry.isDirectory() }))
  }

  private async readLocalContext(path: string, child: string | undefined, range: Range) {
    const root = resolve(this.cwd, path)
    if (protectedFilePath(root)) throw HttpError.coded(403, 'path_inaccessible')
    await this.inside(root, root)
    if (!(await stat(root)).isDirectory()) {
      if (child) throw HttpError.coded(400, 'folder_only')
      return this.readText(root, range)
    }
    const target = await this.inside(this.target(child ?? '.', root), root)
    if ((await stat(target)).isDirectory()) return { entries: await this.list(target) }
    return this.readText(target, range)
  }

  private async runTool(tool: Tool) {
    this.signal.throwIfAborted()
    if (!this.scope.files && tool.tool !== 'list_context' && tool.tool !== 'read_context') throw HttpError.coded(403, 'linked_only')
    switch (tool.tool) {
      case 'list_context': return this.readContext(this.signal)
      case 'read_context': return this.readContext(this.signal, tool.id, path => this.readLocalContext(path, tool.path, tool), tool.page)
      case 'read_file': return this.readText(await this.inside(this.target(tool.path)), tool)
      case 'list_files': return this.list(await this.inside(this.target(tool.path)))
      case 'write_file':
      case 'patch_file': return this.writeText(tool)
    }
  }
}
