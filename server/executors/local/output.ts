import { isRetryableExecutionError } from '../../../shared/execution-errors.ts'

export function isCursorExecutionError(output: string | undefined): output is string {
  // Cursor can stream a retriable error as the reply and still report end_turn.
  return output !== undefined && isRetryableExecutionError(output)
}
