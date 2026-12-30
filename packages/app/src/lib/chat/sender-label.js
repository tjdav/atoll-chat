import { placeholderName } from './room-members.js'

/**
 * Resolves a message sender's display label.
 *
 * Precedence: manual local nickname → shared peer display name (or the
 * provisional username saved as the peer's name) → direct-room title → the
 * spec's `@last6` placeholder. Raw user ids never reach the UI.
 */
export function resolveSenderLabel(id, {
  nickname = null,
  peerName = null,
  directRoomTitle = '',
  selfLabel = 'You'
} = {}) {
  const alias = String(nickname ?? '').trim()
  if (alias) return alias
  const raw = String(id ?? '')
  if (!raw || raw.toLowerCase() === 'you') return selfLabel
  const learned = String(peerName ?? '').trim()
  if (learned) return learned
  const title = String(directRoomTitle ?? '').trim()
  if (title) return title
  return placeholderName(raw)
}
