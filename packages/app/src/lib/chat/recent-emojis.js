/**
 * Recently used reaction emojis for the quick reaction menu.
 *
 * Stored in encrypted preferences under a synced per-account key.
 */
export const RECENT_REACTION_EMOJIS_KEY = 'app:recentReactionEmojis'
export const RECENT_REACTION_LIMIT = 6
export const DEFAULT_REACTION_EMOJIS = Object.freeze(['👍', '❤️', '😂', '🎉', '😮', '😢'])

/** Normalize stored/untrusted values into a unique, bounded list. */
export function normalizeRecentReactions (value) {
  const source = Array.isArray(value) ? value : []
  const result = []
  for (const raw of source) {
    const emoji = typeof raw === 'string' ? raw.trim() : ''
    if (!emoji || result.includes(emoji)) continue
    result.push(emoji)
    if (result.length >= RECENT_REACTION_LIMIT) break
  }
  return result
}

/** Move an emoji to the front of the recent-reaction list. */
export function rememberRecentReaction (value, emoji) {
  const next = typeof emoji === 'string' ? emoji.trim() : ''
  const current = normalizeRecentReactions(value)
  if (!next) return current
  return [next, ...current.filter((item) => item !== next)].slice(0, RECENT_REACTION_LIMIT)
}

/** Six emoji slots for the quick menu, padded with defaults. */
export function quickReactionEmojis (value) {
  const result = normalizeRecentReactions(value)
  for (const fallback of DEFAULT_REACTION_EMOJIS) {
    if (result.length >= RECENT_REACTION_LIMIT) break
    if (!result.includes(fallback)) result.push(fallback)
  }
  return result.slice(0, RECENT_REACTION_LIMIT)
}
