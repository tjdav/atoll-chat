/**
 * Room invite helpers (V2-47c).
 *
 * The server returns the invite code only once, on creation; later listings
 * expose the invite id, uses and expiry but not the code. Rows therefore keep
 * the code when this session created it and fall back to a "code hidden"
 * presentation otherwise. Regenerating creates the replacement first and
 * revokes the old invite afterwards, so a failed create never leaves the room
 * without a working link.
 */

/**
 * Deep link consumed by the join extension.
 *
 * @param {string} origin
 * @param {string} code
 */
export function inviteLink(origin, code) {
  const base = String(origin ?? '').replace(/\/+$/, '')
  return `${base}/app/?rail=core.join&detail=join&id=${encodeURIComponent(String(code ?? ''))}`
}

/**
 * Normalizes an invite from either the create response or the list response.
 *
 * @param {object} item
 */
export function normalizeInvite(item = {}) {
  const id = String(item.id ?? '')
  return {
    id,
    code: item.code ? String(item.code) : null,
    maxUses: Number.isFinite(Number(item.max_uses)) ? Number(item.max_uses) : null,
    currentUses: Number(item.current_uses ?? 0),
    expiresAt: item.expires_at ?? null,
    revokedAt: item.revoked_at ?? null,
    createdAt: item.created_at ?? null
  }
}

/**
 * Merges a fresh list response with invites created in this session (which
 * carry the only copy of their code) and drops revoked ones.
 *
 * @param {object[]} listed invites from GET /rooms/:id/invites
 * @param {object[]} known invites already in memory
 */
export function mergeInvites(listed = [], known = []) {
  const byId = new Map()
  for (const item of known) {
    if (item?.id) byId.set(item.id, item)
  }
  const merged = []
  const seen = new Set()
  for (const raw of listed) {
    const next = normalizeInvite(raw)
    if (!next.id) continue
    seen.add(next.id)
    if (next.revokedAt) continue
    const previous = byId.get(next.id)
    merged.push({ ...previous, ...next, code: next.code ?? previous?.code ?? null })
  }
  // Session-created invites the server did not list (e.g. offline) stay only
  // when they were never revoked and were not listed as revoked.
  for (const item of known) {
    if (!item?.id || item.revokedAt || seen.has(item.id)) continue
    merged.push(item)
  }
  return merged
}

const authHeaders = (token) => ({
  ...(token ? { authorization: `Bearer ${token}` } : {}),
  'content-type': 'application/json'
})

async function readError(res) {
  const body = await res.json().catch(() => ({}))
  return String(body?.error ?? '')
}

/**
 * GET /rooms/:id/invites
 *
 * @returns {Promise<object[]>} normalized active invites
 */
export async function listRoomInvites(roomId, { token = null, fetchFn = globalThis.fetch } = {}) {
  if (!roomId || typeof fetchFn !== 'function') return []
  const res = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/invites`, {
    headers: authHeaders(token)
  })
  if (!res.ok) {
    const error = new Error('invite_list_failed')
    error.status = res.status
    error.code = await readError(res)
    throw error
  }
  const body = await res.json().catch(() => ({}))
  const items = Array.isArray(body) ? body : (body.invites ?? [])
  return items.map(normalizeInvite).filter((invite) => invite.id && !invite.revokedAt)
}

/**
 * POST /rooms/:id/invites
 *
 * @returns {Promise<object>} the created invite, including its code
 */
export async function createRoomInvite(roomId, { token = null, fetchFn = globalThis.fetch, maxUses = 10, expiresInDays } = {}) {
  if (!roomId || typeof fetchFn !== 'function') throw new Error('invite_create_unavailable')
  const res = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/invites`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      max_uses: maxUses,
      ...(expiresInDays ? { expires_in_days: expiresInDays } : {})
    })
  })
  if (!res.ok) {
    const error = new Error('invite_create_failed')
    error.status = res.status
    error.code = await readError(res)
    throw error
  }
  return normalizeInvite(await res.json().catch(() => ({})))
}

/**
 * DELETE /rooms/:id/invites/:inviteId
 *
 * @returns {Promise<{ ok: boolean, status: number, code: string }>}
 */
export async function revokeRoomInvite(roomId, inviteId, { token = null, fetchFn = globalThis.fetch } = {}) {
  if (!roomId || !inviteId || typeof fetchFn !== 'function') {
    return { ok: false, status: 0, code: 'invalid_request' }
  }
  const res = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(inviteId)}`,
    { method: 'DELETE', headers: authHeaders(token) }
  )
  if (res.ok) return { ok: true, status: res.status, code: '' }
  return { ok: false, status: res.status, code: await readError(res) }
}

/**
 * Creates a replacement invite, then revokes `inviteId`.
 * The old invite is only revoked once the new one exists.
 *
 * @returns {Promise<{ created: object, revoked: boolean, revokeCode?: string }>}
 */
export async function regenerateRoomInvite(roomId, inviteId, options = {}) {
  const created = await createRoomInvite(roomId, options)
  const revoked = inviteId ? await revokeRoomInvite(roomId, inviteId, options) : { ok: true }
  return { created, revoked: Boolean(revoked.ok), revokeCode: revoked.code || undefined }
}
