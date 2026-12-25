import type { ModelList } from '../../../../shared/model-options.ts'
import { HttpError } from '../../../errors.ts'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { Engine } from '../../../../shared/contracts.ts'
import { engineGuides } from '../../../../shared/engines.ts'
import { AcpRpc } from '../../../acp-rpc.ts'
import { array, object, RpcError, string } from '../../../rpc.ts'
import type { EngineRpc, JsonObject } from '../../../rpc.ts'
import { DirectoryTrustRequired } from '../directory-trust.ts'
import { isCursorExecutionError } from '../output.ts'
import type { LocalTransport } from '../types.ts'

const probeTimeout = 8_000
const sessionSetupTimeout = 20_000
const clientInfo = { name: 'octoday', title: 'OctoDay', version: '0.1.0' }

export const acpAuthRequired = (error: unknown) => error instanceof RpcError && error.code === -32000

function choices(options: unknown): JsonObject[] {
  return array(options).map(object).flatMap(entry => Array.isArray(entry.options) ? choices(entry.options) : [entry])
}
const normalize = (value: string) => value.trim().toLowerCase().replaceAll('_', '-').replaceAll(' ', '-')

async function applyOption(rpc: EngineRpc, engine: Engine, session: JsonObject, sessionId: string, category: 'mode' | 'model') {
  const legacy = object(category === 'mode' ? session.modes : session.models)
  const descriptor = array(session.configOptions).map(object).find(option => option.category === category && string(option.id))
  const advertised = [
    ...choices(descriptor?.options),
    ...array(category === 'mode' ? legacy.availableModes : legacy.availableModels).map(object),
  ].map(entry => ({ id: string(entry.value ?? entry.modeId ?? entry.modelId ?? entry.id), name: string(entry.name) })).filter(item => item.id)
  const desired = category === 'mode' ? engine.mode : engine.model
  const modeOptions = { agent: ['default'], ask: ['ask', 'read-only', 'plan'], plan: ['plan', 'read-only'] }
  const preferred = category === 'mode' ? modeOptions[engine.mode] : [normalize(desired)]
  const exact = category === 'model' ? advertised.find(item => item.id === desired) : undefined
  const selected = exact ?? preferred.map(value => advertised.find(item => normalize(item.id) === value || normalize(item.name) === value)).find(Boolean)
  const target = selected?.id ?? (category === 'mode' && engineGuides[engine.provider].model !== 'cursor'
    ? (engine.mode === 'agent' ? 'default' : 'plan') : desired)
  const current = descriptor?.currentValue ?? (category === 'mode' ? legacy.currentModeId : legacy.currentModelId)
  const label = category === 'mode' ? '运行模式' : '模型'
  if (category === 'mode' && advertised.length && !selected) {
    throw new Error(`${engine.name} 未提供「${desired}」所需的${engine.mode === 'agent' ? '开发' : '只读'}模式`)
  }
  if (target === current) return
  try {
    if (descriptor) {
      const updated = await rpc.call('session/set_config_option', { sessionId, configId: descriptor.id, value: target }, sessionSetupTimeout)
      if (Array.isArray(updated.configOptions)) session.configOptions = updated.configOptions
      else descriptor.currentValue = target
    } else if (category === 'mode') await rpc.call('session/set_mode', { sessionId, modeId: target })
    else {
      await rpc.call('session/set_model', { sessionId, modelId: target })
      legacy.currentModelId = target
    }
  } catch (error) {
    if (error instanceof RpcError && error.code === -32000) throw error
    throw new Error(`${engine.name} 无法设置${label}「${desired}」 · ${error instanceof Error ? error.message : '请检查引擎设置'}`)
  }
}

function option(session: JsonObject, category: string) {
  return array(session.configOptions).map(object).find(item => item.category === category && string(item.id))
}

export function acpModels(session: JsonObject): ModelList {
  const model = option(session, 'model')
  const legacy = object(session.models)
  const efforts = choices(option(session, 'thought_level')?.options).map(entry => string(entry.value)).filter(Boolean)
  const current = string(model?.currentValue ?? legacy.currentModelId)
  const models = [...choices(model?.options), ...array(legacy.availableModels).map(object)].map(entry => {
    const id = string(entry.value ?? entry.modelId ?? entry.id)
    return { id, name: string(entry.name) || id, ...(current === id && { efforts }) }
  }).filter(item => item.id)
  return { models: [...new Map(models.map(item => [item.id, item])).values()], current, currentEfforts: efforts }
}

export async function configureAcp(rpc: EngineRpc, engine: Engine, session: JsonObject, id: string) {
  if (engine.mode !== 'agent' || engine.provider === 'antigravity') await applyOption(rpc, engine, session, id, 'mode')
  if (engine.model) await applyOption(rpc, engine, session, id, 'model')
  if (engine.effort) {
    const descriptor = option(session, 'thought_level')
    if (!descriptor || !choices(descriptor.options).some(entry => entry.value === engine.effort)) {
      throw HttpError.coded(400, 'effort_invalid')
    }
    if (descriptor.currentValue !== engine.effort) {
      await rpc.call('session/set_config_option', { sessionId: id, configId: descriptor.id, value: engine.effort }, sessionSetupTimeout)
    }
  }
}

export const acpTransport: LocalTransport = {
  id: 'acp',
  capabilities: { steer: false },
  connect(launch, args, receive, log, cancelled = () => {}) {
    return new AcpRpc({ ...launch, args }, receive, log, cancelled)
  },
  async initialize(rpc, name, clientCapabilities = {}) {
    const result = await rpc.call('initialize', { protocolVersion: PROTOCOL_VERSION, clientInfo, clientCapabilities }, probeTimeout)
    if (result.protocolVersion !== PROTOCOL_VERSION) throw new Error(`${name} 未协商 ACP v1，请检查 CLI 版本`)
    return result
  },
  async open(rpc, engine, cwd, init, options) {
    if (options.resumeId && object(init.agentCapabilities).loadSession !== true) throw new Error('此引擎未声明支持恢复 ACP 会话')
    const request = options.request ?? ((method, params) => rpc.call(method, params, sessionSetupTimeout))
    const session = await request(options.resumeId ? 'session/load' : 'session/new',
      { cwd, mcpServers: [], ...(options.resumeId && { sessionId: options.resumeId }) }).catch(error => {
        if (engine.provider === 'cursor' && error instanceof RpcError && error.code === -32600) {
          const match = /^(?:Invalid request: )?Workspace Trust Required: (.+) is not trusted\./.exec(error.message)
          if (match) throw new DirectoryTrustRequired(engine.provider, match[1], error.message)
        }
        throw error
      })
    const id = options.resumeId ?? string(session.sessionId)
    if (!id) throw new Error(`${engine.name} 未返回会话 ID`)
    await configureAcp(rpc, engine, session, id)
    return { id, model: acpModels(session).current }
  },
  acceptsImages(init) {
    return object(object(init.agentCapabilities).promptCapabilities).image === true
  },
  async submit(rpc, context, input) {
    const result = await rpc.call('session/prompt', { sessionId: context.sessionId, prompt: input }, 0)
    context.emit('native', 'session/prompt:result', result)
    if (result.stopReason !== 'end_turn') throw new Error(`${context.name} 停止 · ${string(result.stopReason) || '未知原因'}`)
    const output = (context.turn.partial || context.turn.output).trim()
    if (engineGuides[context.provider].model === 'cursor' && isCursorExecutionError(output)) throw new Error(output)
    return output
  },
  receive(turn, _sessionId, method, params, emit) {
    if (method === 'session/update') {
      const update = object(params.update)
      const type = string(update.sessionUpdate)
      if (type === 'agent_message_chunk' && turn) {
        const text = string(object(update.content).text)
        const afterTool = !!turn.output && !turn.partial
        turn.partial += text
        if (text) emit('agent_text', type, { id: turn.key, text, ...(afterTool && { afterTool }) })
      } else {
        if (type === 'tool_call' && turn?.partial.trim()) { turn.output = turn.partial; turn.partial = '' }
        emit('agent_item', type || method, update)
      }
    } else if (['cursor/update_todos', 'cursor/task', 'cursor/generate_image'].includes(method)) {
      emit('agent_item', method, params)
    }
  },
  async interrupt(rpc, sessionId) {
    await rpc.notify('session/cancel', { sessionId })
  },
  async steer() { return false },
}
