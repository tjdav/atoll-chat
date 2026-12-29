/**
 * Room-creation naming and mode helpers (V2-47a).
 *
 * The server stores no room name: it lives in the encrypted metadata. These
 * helpers compute the default name from the people being added and decide
 * between the direct (1:1) and group presentation.
 */

import { placeholderName } from './room-members.js'

export const MAX_ROOM_NAME_LENGTH = 100
/** Exactly two participants (self + one peer) is a direct conversation. */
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

/**
 * The label shown for a selected person. A display name learned locally wins;
 * a brand-new peer is labelled with the username the user entered because the
 * server cannot reveal their encrypted display name before they message.
 *
 * @param {string} knownName
 * @param {string} username
 */
export function memberLabel(knownName, username) {
  const known = String(knownName ?? '').trim()
  if (known) return known
  return String(username ?? '').trim()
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

/**
 * The room name used at creation. Direct rooms always use the peer's label
 * (custom-room controls are hidden for them); groups use a trimmed custom
 * name when the user edited it, otherwise the generated default.
 *
 * @param {{ customName?: unknown, memberNames?: string[], direct?: boolean, fallback?: string }} [options]
 */
export function resolveRoomName({ customName = '', memberNames = [], direct = false, fallback = '' } = {}) {
  const custom = direct ? '' : sanitizeRoomName(customName)
  if (custom) return custom
  const derived = defaultRoomName(memberNames)
  if (derived) return derived
  return sanitizeRoomName(fallback)
}

const cleanText = (value) => String(value ?? '').trim().replace(/\s+/g, ' ')
const cleanId = (value) => String(value ?? '').trim()

/**
 * Builds the encrypted creation-time participant name snapshot used by
 * viewer-relative room titles.
 *
 * @param {{ self?: { userId?: string | null, name?: string } | null, members?: Array<{ userId?: string | null, name?: string }> }} [options]
 */
export function buildMemberNameSnapshot({ self = null, members = [] } = {}) {
  const snapshot = {}
  const add = (entry) => {
    const id = cleanId(entry?.userId ?? entry?.id)
    const name = cleanText(entry?.name ?? entry?.displayName)
    if (id && name) snapshot[id] = name
  }
  add(self)
  for (const member of members ?? []) add(member)
  return snapshot
}

/**
 * Resolves the title a specific viewer should see for a room.
 *
 * Direct rooms and auto-named groups carry a participant name snapshot; each
 * viewer derives the title from the other participants only. Local nicknames
 * and learned peer profile names win over the creation snapshot, and a
 * viewer's own name is never used as a fallback.
 *
 * @param {{
 *   metadata?: object | null,
 *   selfId?: string | null,
 *   selfNames?: string[],
 *   peerNames?: Record<string, string>,
 *   nicknames?: Record<string, string>,
 *   peerIdHint?: string | null,
 *   fallback?: string
 * }} [options]
 */
export function resolveRoomTitle({
  metadata = null,
  selfId = null,
  selfNames = [],
  peerNames = {},
  nicknames = {},
  peerIdHint = null,
  fallback = ''
} = {}) {
  const meta = metadata ?? {}
  const selfKey = cleanId(selfId)
  const snapshot = meta?.member_names && typeof meta.member_names === 'object'
    ? meta.member_names
    : null
  const nameFor = (id) => {
    const key = cleanId(id)
    if (!key || key === selfKey) return ''
    const nickname = cleanText(nicknames?.[key])
    if (nickname) return nickname
    const learned = cleanText(peerNames?.[key])
    if (learned) return learned
    const snapshotName = cleanText(snapshot?.[key])
    if (snapshotName) return snapshotName
    return placeholderName(key)
  }

  if (meta.direct) {
    const hint = cleanId(peerIdHint)
    let peerId = hint && hint !== selfKey ? hint : ''
    if (!peerId && snapshot) {
      peerId = Object.keys(snapshot).map(cleanId).find((id) => id && id !== selfKey) ?? ''
    }
    const creator = cleanId(meta.created_by)
    if (!peerId && creator && creator !== selfKey) peerId = creator

    if (peerId) {
      const nickname = cleanText(nicknames?.[peerId])
      if (nickname) return nickname
      const learned = cleanText(peerNames?.[peerId])
      if (learned) return learned
      const snapshotName = cleanText(snapshot?.[peerId])
      if (snapshotName) return snapshotName
    }

    const legacy = cleanText(meta.name)
    const untitled = legacy === 'Untitled room'
    const creatorIsSelf = Boolean(selfKey && creator === selfKey)
    const ownNames = new Set(
      (selfNames ?? []).map((name) => cleanText(name).toLowerCase()).filter(Boolean)
    )
    // Legacy direct rooms only stored the creator's peer name. For the
    // creator that stored value is still safe; for the recipient it is their
    // own name, so never use it.
    if (legacy && !untitled && (creatorIsSelf || (!creator && !ownNames.has(legacy.toLowerCase())))) {
      return legacy
    }
    if (peerId) return placeholderName(peerId)
    return cleanText(fallback)
  }

  if (meta.name_auto && snapshot) {
    const ids = [...new Set(
      Object.keys(snapshot).map(cleanId).filter((id) => id && id !== selfKey)
    )]
    const generated = defaultRoomName(ids.map(nameFor).filter(Boolean))
    if (generated) return generated
  }
  return cleanText(meta.name) || cleanText(fallback)
}
