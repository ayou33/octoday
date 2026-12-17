import { createInstance } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { languageOptions } from '../../shared/preferences.ts'
import type { Language } from '../../shared/preferences.ts'
import zh from './zh-CN/index.ts'
import type { BackendModule } from 'i18next'

type Base = typeof zh
type Translations = { [M in keyof Base]: Record<keyof Base[M], string> }
export const languageLoaders = {
  'zh-CN': async () => zh,
  en: async () => (await import('./en/index.ts')).default,
} satisfies Record<Language, () => Promise<Translations>>
export type TranslationKey = { [M in keyof Base]: `${M}.${keyof Base[M] & string}` }[keyof Base]
type Text<K> = K extends `${infer M extends keyof Base}.${infer P}` ? Base[M][P & keyof Base[M]] : never
type Variables<S> = S extends `${string}{{${infer V}}}${infer Rest}` ? V | Variables<Rest> : never
type Params<K> = [Variables<Text<K>>] extends [never] ? [] : [Record<Variables<Text<K>>, string | number>]

export const i18n = createInstance()
const backend: BackendModule = {
  type: 'backend',
  init() {},
  read(language, _namespace, done) {
    if (!Object.hasOwn(languageLoaders, language)) return done(new Error('Unsupported language'), false)
    void languageLoaders[language as Language]().then(data => done(null, data), error => done(error, false))
  },
}

void i18n.use(backend).use(initReactI18next).init({
  lng: browserLanguage(),
  fallbackLng: 'zh-CN',
  resources: { 'zh-CN': { translation: zh } },
  partialBundledLanguages: true,
  load: 'currentOnly',
  interpolation: { escapeValue: false },
})

export function browserLanguage(preferences: readonly string[] = typeof window === 'undefined' ? [] : [...navigator.languages, navigator.language]): Language {
  for (const preference of preferences) {
    const tag = preference.toLowerCase()
    const match = languageOptions.find(item => [item.value.toLowerCase(), item.locale.toLowerCase()].includes(tag))
      ?? languageOptions.find(item => item.locale.toLowerCase().split('-')[0] === tag.split('-')[0])
    if (match) return match.value
  }
  return 'zh-CN'
}

export function currentLocale() {
  return languageOptions.find(item => item.value === i18n.resolvedLanguage) ?? languageOptions[0]
}

export function tr<K extends TranslationKey>(key: K, ...args: Params<K>): string {
  return i18n.t(String(key), { replace: args[0] })
}
