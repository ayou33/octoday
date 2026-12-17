import { errorDetails } from '../../shared/error-details.ts'
import type { ErrorDetails } from '../../shared/error-details.ts'
import { i18n } from './index.ts'
import { errorKeys } from './error-keys.ts'

type ServerIssue = Partial<ErrorDetails> & { message?: string }

function localize({ code, params }: ServerIssue, fallback: string, depth = 0): string {
  if (!code || !Object.hasOwn(errorKeys, code)) return fallback
  const replace = { ...params }
  if (code === 'engine_auto' && typeof replace.names === 'string' && depth < 3) {
    replace.names = replace.names.split('、').map(name => {
      const nested = errorDetails(name)
      return nested ? localize(nested, name, depth + 1) : name
    }).join(i18n.resolvedLanguage === 'zh-CN' ? '、' : ', ')
  }
  // Only nested diagnostics are translatable. Names, paths and other arguments are opaque.
  for (const key of ['detail', 'reason']) {
    const value = replace[key]
    if (depth < 3 && typeof value === 'string') {
      const nested = errorDetails(value)
      if (nested) replace[key] = localize(nested, value, depth + 1)
    }
  }
  return i18n.t(errorKeys[code], { replace, skipInterpolation: !params })
}

export function serverMessage(message: string) {
  const details = errorDetails(message)
  return details ? localize(details, message) : message
}

export function responseError(result: ServerIssue & { error?: string; issues?: ServerIssue[] }) {
  if (result.issues?.length) {
    return result.issues.map(issue => localize(issue, issue.message ?? '')).join(' · ')
  }
  const original = result.error ?? ''
  return result.code ? localize(result, original) : serverMessage(original)
}
