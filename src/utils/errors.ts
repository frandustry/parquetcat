export class UserFacingError extends Error {
  readonly code: string
  readonly detail?: string

  constructor(code: string, message: string, detail?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'UserFacingError'
    this.code = code
    if (detail !== undefined) this.detail = detail
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof UserFacingError) return error.message
  if (error instanceof DOMException && error.name === 'AbortError') return 'The operation was cancelled.'
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return 'An unexpected error occurred.'
}

export function errorDetail(error: unknown): string | undefined {
  if (error instanceof UserFacingError && error.detail) return error.detail
  if (error instanceof Error && error.message) return error.message
  return undefined
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  )
}

export function unknownToError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}
