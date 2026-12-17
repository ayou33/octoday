import { httpErrors } from '../../shared/http-errors.ts'
import type { HttpErrorCode } from '../../shared/http-errors.ts'

type Camel<S extends string> = S extends `${infer Head}_${infer Tail}` ? `${Head}${Capitalize<Camel<Tail>>}` : S
export function errorKey<Code extends HttpErrorCode>(code: Code) {
  return code.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()) as Camel<Code>
}

export const errorCodes = Object.keys(httpErrors) as HttpErrorCode[]
export const errorKeys = Object.fromEntries(errorCodes.map(code => [code, 'errors.' + errorKey(code)])) as {
  [Code in HttpErrorCode]: `errors.${Camel<Code>}`
}
