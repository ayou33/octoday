import type { Provider } from '../../shared/engines.ts'
import type { PromptOptimizerProvider } from '../../shared/prompt-optimizer.ts'
import type { Catalog } from '../../shared/contracts.ts'
import engineCursor from '../assets/logos/engine-cursor.svg?raw'
import engineCodex from '../assets/logos/engine-codex.svg?raw'
import engineClaude from '../assets/logos/engine-claude.svg?raw'
import engineCopilot from '../assets/logos/engine-copilot.svg?raw'
import engineOpencode from '../assets/logos/engine-opencode.svg?raw'
import engineAntigravity from '../assets/logos/engine-antigravity.svg?raw'
import apiDeepseek from '../assets/logos/api-deepseek.svg?raw'
import apiOpenai from '../assets/logos/api-openai.svg?raw'
import apiAnthropic from '../assets/logos/api-anthropic.svg?raw'
import apiGemini from '../assets/logos/api-gemini.svg?raw'
import apiXai from '../assets/logos/api-xai.svg?raw'
import apiMistral from '../assets/logos/api-mistral.svg?raw'
import apiQwen from '../assets/logos/api-qwen.svg?raw'
import apiDoubao from '../assets/logos/api-doubao.svg?raw'
import apiKimi from '../assets/logos/api-kimi.svg?raw'
import apiGlm from '../assets/logos/api-glm.svg?raw'
import apiMinimax from '../assets/logos/api-minimax.svg?raw'

// Brand marks are local, build-time assets from @lobehub/icons-static-svg (MIT).
const engineLogos: Record<Provider, string> = {
  cursor: engineCursor, codex: engineCodex, claude: engineClaude,
  copilot: engineCopilot, opencode: engineOpencode, antigravity: engineAntigravity,
}
const apiLogos: Record<PromptOptimizerProvider, string> = {
  deepseek: apiDeepseek, openai: apiOpenai, anthropic: apiAnthropic, gemini: apiGemini, xai: apiXai,
  mistral: apiMistral, qwen: apiQwen, doubao: apiDoubao, kimi: apiKimi, glm: apiGlm, minimax: apiMinimax,
}

function BrandMark({ svg, size = 18, className }: { svg: string; size?: number; className?: string }) {
  return <span className={`brand-logo${className ? ` ${className}` : ''}`} style={{ width: size, height: size }}
    aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
}

export function EngineLogo({ provider, size, className }: { provider: Provider; size?: number; className?: string }) {
  return <BrandMark svg={engineLogos[provider]} size={size} className={className} />
}

export function ApiLogo({ provider, size, className }: { provider: PromptOptimizerProvider; size?: number; className?: string }) {
  return <BrandMark svg={apiLogos[provider]} size={size} className={className} />
}

export function isApiProvider(value: string): value is PromptOptimizerProvider {
  return value in apiLogos
}

// Renders the mark of an executor snapshot even after its configuration was removed.
export function SnapshotExecutorLogo({ executor, size = 14 }: { executor: { provider: Provider } | { kind: 'api'; provider: PromptOptimizerProvider }; size?: number }) {
  return 'kind' in executor
    ? <ApiLogo provider={executor.provider} size={size} />
    : <EngineLogo provider={executor.provider} size={size} />
}

// Resolves an executor id (local engine id or `api:<provider|profile>`) to its brand mark.
export function ExecutorLogo({ catalog, executorId, size, className }: {
  catalog: Pick<Catalog, 'engines' | 'modelApis'>; executorId?: string; size?: number; className?: string
}) {
  if (!executorId) return null
  const engine = catalog.engines.find(item => item.id === executorId)
  if (engine) return <EngineLogo provider={engine.provider} size={size} className={className} />
  const profile = catalog.modelApis?.find(item => item.id === executorId)
  if (profile) return <ApiLogo provider={profile.provider} size={size} className={className} />
  const legacy = executorId.startsWith('api:') ? executorId.slice(4) : ''
  return isApiProvider(legacy) ? <ApiLogo provider={legacy} size={size} className={className} /> : null
}
