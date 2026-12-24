// Transient engine/backend failures that can usually continue in the same session.
export function isRetryableExecutionError(error: string | undefined) {
  return !!error && /^Error: RetriableError: \[[a-z_]+\](?: .*)?$/.test(error.trim())
}
