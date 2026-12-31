/**
 * Room member list helpers: paginated transport, normalization, display-name
 * resolution and role lookup.
 *
 * The server paginates members (cursor + `next_cursor`, default page 50, max
 * 200) and rooms can hold up to 1000 members, so every surface that lists
 * members goes through `fetchRoomMembers` instead of a single-page fetch.
 *
 * Peer display names are end-to-end encrypted with the owner's key and there
 * is no peer-profile endpoint, so a member without a local nickname or a
 * server-provided name (bots) is shown as `@<last-6-of-user-id>`. That is the
 * spec's intended placeholder, not a bug.
 */

const ROLE_ORDER = Object.freeze(['owner', 'moderator', 'member', 'bot'])
const VALID_USER_ROLES = new Set(['owner', 'moderator', 'member'])

/**
 * Placeholder shown when a member's display name is unknown to this device.
 *
 * @param {string | null | undefined} userId
 */
export function placeholderName(userId) {
  const id = String(userId ?? '')
  if (!id) return '@member'
  return `@${id.length > 6 ? id.slice(-6) : id}`
}

/**
 * Normalizes one member from `GET /rooms/:id/members`.
 * Users and bots share a shape; bots carry `bot_id`, a plaintext name and handle.
 *
 * @param {object} item
 * @param {number} [index]
 */
export function normalizeMember(item = {}, index = 0) {
  const isBot = item?.type === 'bot' || item?.bot_id != null
  const userId = String((isBot ? item?.bot_id : (item?.user_id ?? item?.id)) ?? '')
  const declaredRole = isBot ? 'bot' : String(item?.role ?? 'member').toLowerCase()
  const role = isBot || !VALID_USER_ROLES.has(declaredRole) ? (isBot ? 'bot' : 'member') : declaredRole
  return {
    key: `${isBot ? 'bot' : 'user'}:${userId || `unknown-${index}`}`,
    userId: userId || null,
    isBot,
    role,
    handle: isBot ? String(item?.handle ?? '').trim() : '',
    displayName: String(item?.display_name ?? item?.name ?? '').trim(),
    joinedAt: item?.joined_at ?? null
  }
}

/**
 * Display name chain: local nickname → name learned from the peer's encrypted
 * messages → server name (bots/future) → self label → `@last6` placeholder.
 * Nicknames always win (V2-125); peer names are never sent by the server.
 *
 * @param {ReturnType<typeof normalizeMember> | null | undefined} member
 * @param {{ nickname?: string, peerName?: string, selfId?: string | null, selfLabel?: string }} [options]
 */
export function displayNameFor(member, { nickname = '', peerName = '', selfId = null, selfLabel = 'You' } = {}) {
  if (!member) return ''
  const alias = String(nickname ?? '').trim()
  if (alias) return alias
  const learned = String(peerName ?? '').trim()
  if (learned) return learned
  const declared = String(member.displayName ?? '').trim()
  if (declared) return declared
  if (selfId && member.userId === selfId) return selfLabel
  return placeholderName(member.userId)
}

/**
 * The caller's own role in a member list, or `fallback` when the caller is not
 * in the (possibly paginated) list.
 *
 * @param {ReturnType<typeof normalizeMember>[]} members
 * @param {string | null | undefined} selfId
 * @param {string | null} [fallback]
 */
export function ownRole(members, selfId, fallback = null) {
  if (!selfId) return fallback
  const self = (members ?? []).find((member) => !member.isBot && member.userId === selfId)
  return self?.role ?? fallback
}

/**
 * Groups members by role in display order: owners, moderators, members, bots.
 * Empty groups are omitted.
 *
 * @param {ReturnType<typeof normalizeMember>[]} members
 */
export function groupMembers(members = []) {
  const buckets = new Map(ROLE_ORDER.map((role) => [role, []]))
  for (const member of members) {
    if (!member) continue
    buckets.get(member.role)?.push(member)
  }
  return ROLE_ORDER
    .filter((role) => buckets.get(role).length > 0)
    .map((role) => ({ role, members: buckets.get(role) }))
}

const authHeaders = (token) => (token ? { authorization: `Bearer ${token}` } : {})

/**
 * Fetches every member page for a room.
 *
 * @param {string} roomId
 * @param {{ token?: string | null, fetchFn?: typeof fetch, limit?: number, maxPages?: number }} [options]
 * @returns {Promise<{ members: ReturnType<typeof normalizeMember>[], truncated: boolean }>}
 */
export async function fetchRoomMembers(roomId, {
  token = null,
  fetchFn = globalThis.fetch,
  limit = 200,
  maxPages = 10
} = {}) {
  if (!roomId || typeof fetchFn !== 'function') return { members: [], truncated: false }

  const members = []
  const seenKeys = new Set()
  const seenCursors = new Set()
  let cursor = null
  let truncated = false

  for (let page = 0; page < maxPages; page += 1) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (cursor) query.set('cursor', cursor)
    const res = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/members?${query.toString()}`,
      { headers: authHeaders(token) }
    )
    if (!res.ok) {
      const error = new Error('room_members_fetch_failed')
      error.status = res.status
      throw error
    }

    const body = await res.json().catch(() => ({}))
    const items = Array.isArray(body) ? body : (body.members ?? [])
    for (const [index, item] of items.entries()) {
      const member = normalizeMember(item, members.length + index)
      if (seenKeys.has(member.key)) continue
      seenKeys.add(member.key)
      members.push(member)
    }

    const next = Array.isArray(body) ? null : body.next_cursor
    if (!next || seenCursors.has(next)) break
    if (page === maxPages - 1) {
      truncated = true
      break
    }
    seenCursors.add(next)
    cursor = String(next)
  }

  return { members, truncated }
}

/**
 * Calls one of the member moderation endpoints.
 *
 * @param {string} roomId
 * @param {string} userId
 * @param {'DELETE' | 'POST'} method
 * @param {string} suffix
 * @param {{ token?: string | null, fetchFn?: typeof fetch }} [options]
 * @returns {Promise<{ ok: boolean, status: number, code: string }>}
 */
async function memberAction(roomId, userId, method, suffix, {
  token = null,
  fetchFn = globalThis.fetch
} = {}) {
  if (!roomId || !userId || typeof fetchFn !== 'function') {
    return { ok: false, status: 0, code: 'invalid_request' }
  }
  const res = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}${suffix}`,
    { method, headers: authHeaders(token) }
  )
  if (res.ok) return { ok: true, status: res.status, code: '' }
  const body = await res.json().catch(() => ({}))
  return { ok: false, status: res.status, code: String(body?.error ?? '') }
}

/** `DELETE /rooms/:id/members/:uid` — owner, or moderator in Discord mode. */
export function kickMember(roomId, userId, options = {}) {
  return memberAction(roomId, userId, 'DELETE', '', options)
}

/** `POST /rooms/:id/members/:uid/promote` — owner, Discord mode only. */
export function promoteMember(roomId, userId, options = {}) {
  return memberAction(roomId, userId, 'POST', '/promote', options)
}

/** `POST /rooms/:id/members/:uid/demote` — owner, Discord mode only. */
export function demoteMember(roomId, userId, options = {}) {
  return memberAction(roomId, userId, 'POST', '/demote', options)
}
