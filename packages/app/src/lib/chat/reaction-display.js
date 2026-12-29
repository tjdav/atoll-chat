/**
 * Pure presentation helpers for message reactions.
 *
 * Reactions arrive from storage as `{ emoji, count, byMe, by }`. These
 * helpers keep the floating badge summary and the who-reacted list derived
 * from the same rules so both surfaces stay consistent.
 */

export const REACTION_BADGE_LIMIT = 3

/** True when a reaction actor id refers to the local user. */
export function isSelfReactor (id, selfId = null) {
  const raw = String(id ?? '')
  if (!raw) return false
  if (raw.toLowerCase() === 'you') return true
  return selfId != null && raw === String(selfId)
}

/** Splits a message's reactions into capsule segments and an overflow count. */
export function badgeReactionSummary (reactions, limit = REACTION_BADGE_LIMIT) {
  const items = Array.isArray(reactions)
    ? reactions.filter((reaction) => reaction?.emoji)
    : []
  const capped = Math.max(0, Number(limit) || 0)
  return {
    visible: items.slice(0, capped),
    overflow: Math.max(0, items.length - capped)
  }
}

/**
 * Unique reactor ids for one emoji reaction, with the local user first.
 * Reaction rows are stored per client, so the same person can appear more
 * than once in `by`; the list shows each person once.
 */
export function reactorIdsFor (reaction, selfId = null) {
  const ids = []
  const seen = new Set()
  for (const value of Array.isArray(reaction?.by) ? reaction.by : []) {
    const id = String(value ?? '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  const own = ids.filter((id) => isSelfReactor(id, selfId))
  const others = ids.filter((id) => !isSelfReactor(id, selfId))
  if (reaction?.byMe && own.length === 0 && (selfId != null || ids.length === 0)) {
    return [selfId != null ? String(selfId) : 'You', ...others]
  }
  return [...own, ...others]
}

/** Builds the grouped model rendered by the who-reacted surface. */
export function buildReactionDetails (reactions, { selfId = null, labelFor = (id) => String(id ?? '') } = {}) {
  const items = Array.isArray(reactions)
    ? reactions.filter((reaction) => reaction?.emoji)
    : []
  return items.map((reaction) => ({
    emoji: reaction.emoji,
    count: Number(reaction.count) || 0,
    byMe: Boolean(reaction.byMe),
    reactors: reactorIdsFor(reaction, selfId).map((id) => ({
      id,
      name: labelFor(id),
      isSelf: isSelfReactor(id, selfId)
    }))
  }))
}
