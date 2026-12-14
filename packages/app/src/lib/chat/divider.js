/**
 * New-messages divider positioning (V2-112).
 *
 * The divider marks the first unread message. It is only meaningful when
 * something actually unread follows the last-read position.
 */

/**
 * @param {Array<{ id: string }>} messages rendered server messages, oldest first
 * @param {string | null} lastReadId
 * @returns {number} index to insert the divider at, or -1 for none
 */
export function dividerIndexFor (messages, lastReadId) {
  if (!Array.isArray(messages) || messages.length === 0) return -1
  // No read state yet: everything is unread, so the divider sits at the top.
  if (!lastReadId) return 0
  const index = messages.findIndex((message) => message.id === lastReadId)
  if (index < 0) return -1
  return index + 1 < messages.length ? index + 1 : -1
}

/**
 * Maps a divider index from the full message list into the paginated window.
 *
 * The thread renders only the newest page. When the first unread message is
 * older than that page there is no in-window anchor, but the top of the
 * window is still entirely unread: the divider belongs at the top.
 *
 * @param {number} dividerIndex index in the full list, or -1
 * @param {number} total messages in the full list
 * @param {number} windowLength messages rendered in the window
 * @returns {{ index: number | null, atTop: boolean }}
 */
export function dividerWindowPosition (dividerIndex, total, windowLength) {
  if (!Number.isFinite(dividerIndex) || dividerIndex < 0) return { index: null, atTop: false }
  const start = Math.max(0, (Number(total) || 0) - (Number(windowLength) || 0))
  if (dividerIndex < start) return { index: null, atTop: true }
  return { index: dividerIndex - start, atTop: false }
}
