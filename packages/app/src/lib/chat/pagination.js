/**
 * Windowed message list (V2-16).
 *
 * The thread renders only the newest page of messages; older ones are loaded
 * on demand through the accessible page control.
 */

export const DEFAULT_PAGE_SIZE = 50

/**
 * @param {Array} messages oldest first
 * @param {number} pageSize
 * @returns {{ visible: Array, hasOlder: boolean }}
 */
export function windowMessages (messages, pageSize = DEFAULT_PAGE_SIZE) {
  const list = Array.isArray(messages) ? messages : []
  const raw = Math.trunc(Number(pageSize))
  const size = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PAGE_SIZE
  return {
    visible: size >= list.length ? list : list.slice(-size),
    hasOlder: list.length > size
  }
}
