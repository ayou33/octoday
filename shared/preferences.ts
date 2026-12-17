import type { TaskType } from './context.ts'

export const languageOptions = [
  { value: 'zh-CN', name: '简体中文', locale: 'zh-CN', title: 'OctoDay · 星期八', month: 'numeric' },
  { value: 'en', name: 'English', locale: 'en-US', title: 'OctoDay', month: 'short' },
] as const
export type Language = (typeof languageOptions)[number]['value']
export const languages = languageOptions.map(item => item.value)
export const themes = ['auto', 'light', 'dark'] as const
export type ThemeMode = (typeof themes)[number]
export const sessionWaitLimits = { min: 1, max: 600 } as const

export const themeOptions: { value: ThemeMode; label: string; hint: string }[] = [
  { value: 'auto', label: '跟随系统', hint: '随系统外观切换' },
  { value: 'light', label: '浅色', hint: '始终使用浅色' },
  { value: 'dark', label: '深色', hint: '始终使用深色' },
]

export type Preferences = {
  dataDirectory: string
  defaultEngineId: string
  defaultTaskType: '' | TaskType
  followOutput: boolean
  recentTaskLimit: number
  sessionWaitSeconds: number
  language: Language | 'auto'
  theme: ThemeMode
}

export const defaultPreferences = {
  dataDirectory: '', defaultEngineId: '', defaultTaskType: '', followOutput: true, recentTaskLimit: 5, sessionWaitSeconds: 60, theme: 'auto', language: 'auto',
} satisfies Preferences
