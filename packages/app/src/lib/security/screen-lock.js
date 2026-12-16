/**
 * Screen lock decision (V2-95).
 *
 * The shell records when the app was backgrounded and asks this on return:
 * the lock only applies when it is enabled and the app stayed away longer
 * than the configured timeout.
 */

/**
 * @param {{ enabled?: boolean, timeoutMinutes?: number, backgroundedForMs?: number }} [options]
 * @returns {boolean}
 */
export function shouldLock({ enabled = false, timeoutMinutes = 5, backgroundedForMs = 0 } = {}) {
  if (!enabled) return false
  const minutes = Number(timeoutMinutes)
  const timeoutMs = Math.max(0, Number.isFinite(minutes) ? minutes : 5) * 60_000
  return Math.max(0, Number(backgroundedForMs) || 0) >= timeoutMs
}
