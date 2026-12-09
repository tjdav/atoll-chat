/** Error shaped like the platform abort error so callers can rethrow it. */
export function abortError() {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  return err
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

export function isAbortError(err) {
  return err?.name === 'AbortError'
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
