/**
 * Room-creation naming and mode helpers (V2-47a).
 *
 * The server stores no room name: it lives in the encrypted metadata. These
 * helpers only compute the default name shown when the user does not
 * customize it, and decide between the 1:1 and group presentation.
 */

export const MAX_ROOM_NAME_LENGTH = 100
/** Groups stop being "small" here: the customize disclosure expands itself. */
export const NUDGE_MEMBER_COUNT = 5
/** Exactly two participants is a direct (1:1) conversation. */
export const DIRECT_MEMBER_COUNT = 2

/**
 * Trims a user-supplied room name and caps it at the metadata-friendly
 * length. Returns '' when nothing usable remains.
 *
 * @param {unknown} raw
 * @param {{ max?: number }} [options]
 */
export function sanitizeRoomName(raw, { max = MAX_ROOM_NAME_LENGTH } = {}) {
  const value = String(raw ?? '').trim().replace(/\s+/g, ' ')
  return value.length > max ? value.slice(0, max).trim() : value
}

/** True when the room has exactly two participants (self + one peer). */
export function isDirectRoom(memberCount) {
  return Number(memberCount) === DIRECT_MEMBER_COUNT
}

/** True once a room is big enough to nudge the user toward a custom name. */
export function shouldNudge(memberCount) {
  return Number(memberCount) >= NUDGE_MEMBER_COUNT
}

/**
 * Default name from the *other* participants' display names.
 *
 * One peer (a 1:1 conversation) uses that peer's name alone. Groups name at
 * most two members and then count the rest, where the count includes the
 * local user: 3 peers → `Alice + Bob + 2` (3 peers + self = 4 participants),
 * matching the spec's `Alice + Bob + 2` for a 4-member room.
 *
 * @param {string[]} otherNames display names of everyone except the local user
 * @param {{ maxNamed?: number }} [options]
 */
export function defaultRoomName(otherNames = [], { maxNamed = 2 } = {}) {
  const names = []
  for (const raw of otherNames) {
    const name = String(raw ?? '').trim()
    if (!name || names.includes(name)) continue
    names.push(name)
  }
  if (names.length === 0) return ''
  if (names.length <= maxNamed) return names.join(' + ')
  // The remainder counts unnamed peers plus the local user.
  const remaining = names.length - maxNamed + 1
  return `${names.slice(0, maxNamed).join(' + ')} + ${remaining}`
}
