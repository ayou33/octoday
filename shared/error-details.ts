import { httpErrors } from './http-errors.ts'
import type { HttpErrorCode } from './http-errors.ts'

export type ErrorParams = Record<string, string | number>
export type ErrorDetails = { code: HttpErrorCode; params?: ErrorParams }

// Stored runs, health checks and shared validators still expose the original protocol text.
const codes = Object.keys(httpErrors) as HttpErrorCode[]
const fixed = new Map<string, HttpErrorCode>(codes.map(code => [httpErrors[code], code]))
const patterns = codes.flatMap(code => {
  if (code === 'report_placeholder' || code === 'command_input') return []
  const parts = httpErrors[code].split(/{{(\w+)}}/)
  if (parts.length === 1) return []
  const keys = parts.filter((_, index) => index % 2 === 1)
  const literals = parts.filter((_, index) => index % 2 === 0)
  return [{ code, keys, literals }]
})

export function errorDetails(message: string): ErrorDetails | undefined {
  const code = fixed.get(message)
  if (code) return { code }
  if (!/[一-龥]/.test(message)) return
  for (const { code, keys, literals } of patterns) {
    const last = literals[literals.length - 1]
    if (!message.startsWith(literals[0]) || !message.endsWith(last)) continue
    let offset = literals[0].length
    const params: ErrorParams = {}
    for (const [index, key] of keys.entries()) {
      const next = literals[index + 1]
      const end = index === keys.length - 1 ? message.length - last.length : message.indexOf(next, offset)
      if (end < offset) break
      params[key] = message.slice(offset, end)
      offset = end + next.length
      if (index === keys.length - 1) return { code, params }
    }
  }
}
