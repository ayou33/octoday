import type { ModelChoice, ModelList } from '../../../shared/model-options.ts'
import type { PromptOptimizerProvider } from '../../../shared/prompt-optimizer.ts'
import { HttpError } from '../../errors.ts'
import { array, object, string } from '../../rpc.ts'
import { anthropicHeaders } from './transports/messages.ts'

// Never accept a URL from a client or a pagination link when forwarding a credential.
const endpoints: Record<PromptOptimizerProvider, string> = {
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models?limit=100',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
  deepseek: 'https://api.deepseek.com/models',
  xai: 'https://api.x.ai/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/models',
  kimi: 'https://api.moonshot.cn/v1/models',
  glm: 'https://api.z.ai/api/paas/v4/models',
  minimax: 'https://api.minimax.cn/v1/models',
}

export async function apiModels(provider: PromptOptimizerProvider, key: string, send = fetch): Promise<ModelList> {
  const url = new URL(endpoints[provider])
  const headers: Record<string, string> = provider === 'anthropic' ? anthropicHeaders(key)
    : provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key }
  const models = new Map<string, ModelChoice>()
  const signal = AbortSignal.timeout(15_000)
  try {
    for (let page = 0; page < 10; page++) {
      const response = await send(url.toString(), { headers, signal, redirect: 'error' })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error()
      }
      const payload = object(await response.json())
      for (const item of array(payload.data ?? payload.models).map(object)) {
        const id = string(item.id ?? item.name).replace(/^models\//, '').trim()
        if (!id || id.length > 150 || id.includes(key) || /embedding|moderation|whisper|^tts-|^dall-e|^gpt-image|^sora-|^text-embedding/i.test(id)) continue
        if (Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) continue
        if (object(item.capabilities).completion_chat === false) continue
        const name = string(item.display_name ?? item.displayName).trim()
        models.set(id, { id, name: name && !name.includes(key) ? name.slice(0, 200) : id })
      }
      const token = provider === 'gemini' ? string(payload.nextPageToken)
        : provider === 'anthropic' && payload.has_more ? string(payload.last_id) : ''
      if (!token) break
      url.searchParams.set(provider === 'gemini' ? 'pageToken' : 'after_id', token)
    }
  } catch {
    throw HttpError.coded(502, 'model_discovery')
  }
  if (!models.size) throw HttpError.coded(502, 'model_discovery')
  return { models: [...models.values()] }
}
