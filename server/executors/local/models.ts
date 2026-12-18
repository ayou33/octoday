import type { Engine } from '../../../shared/contracts.ts'
import { engineGuides, engineTransports } from '../../../shared/engines.ts'
import type { ModelList, ModelChoice } from '../../../shared/model-options.ts'
import { HttpError } from '../../errors.ts'
import { array, object, string } from '../../rpc.ts'
import type { EngineRpc } from '../../rpc.ts'
import { engineLaunch, findExecutable } from './discovery.ts'
import { acpModels, configureAcp } from './transports/acp.ts'
import { localTransports } from './transports/index.ts'

export async function codexModels(rpc: EngineRpc): Promise<ModelList> {
  const models = new Map<string, ModelChoice>()
  let cursor = ''
  for (let page = 0; page < 10; page++) {
    const result = await rpc.call('model/list', { limit: 100, includeHidden: false, ...(cursor && { cursor }) }, 8000)
    for (const entry of array(result.data).map(object)) {
      const id = string(entry.model) || string(entry.id)
      if (!id || entry.hidden) continue
      const efforts = array(entry.supportedReasoningEfforts).map(value => string(object(value).reasoningEffort) || string(value)).filter(Boolean)
      models.set(id, { id, name: string(entry.displayName) || id, efforts, defaultEffort: string(entry.defaultReasoningEffort) })
    }
    cursor = string(result.nextCursor)
    if (!cursor) break
  }
  return { models: [...models.values()] }
}

export async function localModels(engine: Engine, cwd: string, excludeEnv: string[]): Promise<ModelList> {
  const executable = await findExecutable(engine, true)
  if (!executable) throw HttpError.coded(409, 'cli_missing', { engine: engine.name })
  const transport = localTransports[engineTransports[engine.provider]]
  const guide = engineGuides[engine.provider]
  const rpc = transport.connect(engineLaunch(engine.provider, executable, cwd, excludeEnv), guide.args,
    (_method, _params, id) => { if (id !== undefined) rpc.unsupported(id) }, () => {})
  try {
    const init = await transport.initialize(rpc, guide.name)
    if (transport.id === 'codex-app-server') {
      const list = await codexModels(rpc)
      if (!list.models.length) throw new Error()
      return list
    }
    const session = await rpc.call('session/new', { cwd, mcpServers: [] }, 10_000)
    const id = string(session.sessionId)
    if (!id) throw new Error()
    try {
      const initial = acpModels(session)
      const auto = engine.provider === 'cursor' && engine.model.toLowerCase() === 'auto'
      const selected = initial.models.find(item => item.id === engine.model)
        ?? (auto ? initial.models.find(item => item.name.toLowerCase() === 'auto') : undefined)
      await configureAcp(rpc, { ...engine, model: selected?.id ?? '', effort: undefined }, session, id)
      const result = acpModels(session)
      if (!result.models.length && !result.currentEfforts?.length) throw new Error()
      return result
    } finally {
      if (object(object(init.agentCapabilities).sessionCapabilities).close) {
        await rpc.call('session/close', { sessionId: id }, 2000).catch(() => {})
      }
    }
  } catch {
    throw HttpError.coded(502, 'model_discovery')
  } finally {
    await rpc.close()
  }
}
