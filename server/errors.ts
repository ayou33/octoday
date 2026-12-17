import type { z } from 'zod'
import { errorDetails } from '../shared/error-details.ts'
import type { ErrorDetails, ErrorParams } from '../shared/error-details.ts'
import { httpErrors } from '../shared/http-errors.ts'
import type { HttpErrorCode } from '../shared/http-errors.ts'

export class HttpError extends Error {
  readonly status: number
  readonly errorCode?: HttpErrorCode
  readonly params?: ErrorParams
  readonly issues?: string[]

  static coded(status: number, code: HttpErrorCode, params?: ErrorParams) {
    const message = httpErrors[code].replace(/{{(\w+)}}/g, (token, key) => String(params?.[key] ?? token))
    return new HttpError(status, message, code, params)
  }

  constructor(status: number, message: string | string[], errorCode?: HttpErrorCode, params?: ErrorParams) {
    super(Array.isArray(message) ? message.join(' ') : message)
    this.status = status
    this.issues = Array.isArray(message) ? message : undefined
    const details = errorCode ? { code: errorCode, params } : errorDetails(this.message)
    this.errorCode = details?.code
    this.params = details?.params
  }
}

export function validationDetails(issue: z.core.$ZodIssue): ErrorDetails {
  const known = errorDetails(issue.message)
  if (known) return known
  const field = issue.path.map(String).join('.') || 'request'
  if (issue.code === 'too_small') return { code: 'field_min', params: { field, limit: String(issue.minimum) } }
  if (issue.code === 'too_big') return { code: 'field_max', params: { field, limit: String(issue.maximum) } }
  return { code: 'invalid_field', params: { field } }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
