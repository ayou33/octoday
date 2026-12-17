import { httpErrors } from '../../../shared/http-errors.ts'
import type { HttpErrorCode } from '../../../shared/http-errors.ts'
import { errorCodes, errorKey } from '../error-keys.ts'

// The original API messages are the Chinese translations.
export default Object.fromEntries(errorCodes.map(code => [errorKey(code), httpErrors[code]])) as {
  [Code in HttpErrorCode as ReturnType<typeof errorKey<Code>>]: typeof httpErrors[Code]
}
