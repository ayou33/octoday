import type { PromptOptimizerProvider } from './prompt-optimizer.ts'

export type ModelChoice = { id: string; name: string; efforts?: string[]; defaultEffort?: string }
export type ModelList = { models: ModelChoice[]; current?: string; currentEfforts?: string[] }

// Only expose combinations supported by the corresponding request adapter.
// Empty effort keeps the existing provider/model defaults, including explicit opt-outs.
export function apiEfforts(provider: PromptOptimizerProvider, model: string): string[] {
  switch (provider) {
    case 'openai':
      if (/^gpt-5\.[24](?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return ['none', 'low', 'medium', 'high', 'xhigh']
      if (/^gpt-5(?:-mini|-nano)?$/.test(model)) return ['minimal', 'low', 'medium', 'high']
      if (/^o[34](?:-mini)?$/.test(model)) return ['low', 'medium', 'high']
      break
    case 'anthropic':
      if (/^claude-(?:haiku|sonnet|opus)-5-5(?:-\d{8})?$/.test(model)) return ['low', 'medium', 'high', 'xhigh', 'max']
      if (/^claude-(?:opus|sonnet)-4-6$/.test(model)) return ['low', 'medium', 'high', ...(model.includes('opus') ? ['max'] : [])]
      break
    case 'gemini':
      if (/^(?:models\/)?gemini-3(?:\.[15])?-flash(?:-lite)?(?:-preview)?$/.test(model)) return ['minimal', 'low', 'medium', 'high']
      if (/^(?:models\/)?gemini-3\.1-pro-preview$/.test(model)) return ['low', 'medium', 'high']
      break
    case 'deepseek':
      if (model === 'deepseek-v4-pro') return ['none', 'high', 'max']
      if (['deepseek-flash', 'deepseek-v4-flash'].includes(model)) return ['none', 'low', 'high', 'max']
      break
    case 'qwen':
      if (/^qwen(?:3(?:\.5)?-(?:max|plus|flash)|-plus|-flash)$/.test(model)) return ['none', 'enabled']
      break
    case 'doubao':
      if (/^doubao-seed-2-[01]-(?:lite|pro)-\d+$/.test(model)) return ['none', 'enabled']
      break
    case 'kimi':
      if (/^kimi-k2\.[56]$/.test(model)) return ['none', 'enabled']
      break
    case 'glm':
      if (['glm-5.1', 'glm-5.2'].includes(model)) return ['none', 'enabled']
      break
  }
  return []
}
