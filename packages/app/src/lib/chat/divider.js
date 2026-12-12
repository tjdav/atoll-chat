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
