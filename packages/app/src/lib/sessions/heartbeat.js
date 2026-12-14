/**
 * Decides what to do after one session heartbeat attempt.
 *
 * The server drops a participant after its heartbeat timeout (~45s), so a
 * "not a participant" answer means the session must be rejoined instead of
 * being retried. Transport errors keep retrying with a bounded count.
 *
 * @param {number | null} status HTTP status, or null for a network failure
 * @param {number} failures consecutive failures including this one
 * @param {number} [maxFailures]
 * @returns {'ok' | 'retry' | 'disconnect'}
 */
export function heartbeatOutcome(status, failures = 0, maxFailures = 3) {
  if (status !== null && status >= 200 && status < 300) return 'ok'
  if (status === 403 || status === 404 || status === 409) return 'disconnect'
  return failures >= maxFailures ? 'disconnect' : 'retry'
}
