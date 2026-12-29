import { getSessionToken } from './auth/token-store.js'
/**
 * Extract an invite code from a raw code or a join URL.
 */
export function parseInviteCode(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      const qCode = parsed.searchParams.get('id') || parsed.searchParams.get('code')
      if (qCode) return qCode.trim()
      const segments = parsed.pathname.split('/').filter(Boolean)
      return segments[segments.length - 1] ?? ''
    } catch {
      return raw
    }
  }
  return raw
}

/**
 * Inspect an invite code via GET /api/v1/invites/{code}.
 */
export async function inspectInvite(code, { fetchFn = globalThis.fetch, token = null } = {}) {
  const clean = parseInviteCode(code)
  if (!clean) throw new Error('Invite code is required')

  const authToken = token ?? getSessionToken()
  if (authToken && typeof fetchFn === 'function') {
    try {
      const res = await fetchFn(`/api/v1/invites/${encodeURIComponent(clean)}`, {
        headers: { authorization: `Bearer ${authToken}` }
      })
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        return {
          code: clean,
          roomName: data.room_name ?? data.roomName ?? `Room ${clean}`,
          memberCount: data.member_count ?? data.memberCount ?? 1,
          valid: true,
          remote: true
        }
      }
      if (res.status === 404 || res.status === 410) {
        return { code: clean, valid: false, error: 'Invite expired or not found', remote: true }
      }
    } catch {
      // Fall through to local preview
    }
  }

  return {
    code: clean,
    roomName: `Room ${clean}`,
    memberCount: 1,
    valid: true,
    remote: false
  }
}

/**
 * Join a room using an invite code via POST /api/v1/rooms/join.
 */
const parseServerTime = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value
  }
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : null
}

export async function joinRoomByInvite(code, {
  fetchFn = globalThis.fetch,
  token = null,
  chat = null,
  clientId = null,
  userId = null,
  ensureKeyPackages = null
} = {}) {
  const clean = parseInviteCode(code)
  if (!clean) throw new Error('Invite code is required')

  const authToken = token ?? getSessionToken()
  if (authToken && typeof fetchFn === 'function') {
    if (typeof ensureKeyPackages === 'function') {
      try {
        const prepared = await ensureKeyPackages({
          clientId,
          userId,
          token: authToken,
          fetchFn
        })
        if (!prepared || prepared.reason === 'count_failed' || prepared.reason === 'unavailable') {
          throw new Error('key package preparation failed')
        }
      } catch (cause) {
        const error = new Error('key_package_upload_failed', { cause })
        error.code = 'key_package_upload_failed'
        throw error
      }
    }

    const res = await fetchFn('/api/v1/rooms/join', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${authToken}`
      },
      body: JSON.stringify({ code: clean })
    })
    if (!res.ok) {
      let code = ''
      try {
        const body = await res.json()
        code = String(body?.error ?? '')
      } catch {}
      const error = new Error(`Join failed with status ${res.status}`)
      error.status = res.status
      error.code = code
      throw error
    }
    const data = await res.json().catch(() => ({}))
    return {
      roomId: data.room_id ?? data.id ?? `room-${clean}`,
      roomName: data.name ?? `Room ${clean}`,
      code: clean,
      remote: true,
      alreadyMember: Boolean(data.already_member),
      joinedAt: parseServerTime(data.joined_at)
    }
  }

  if (chat && typeof chat.createRoom === 'function') {
    const room = await chat.createRoom(`Joined: ${clean}`)
    return {
      roomId: room.id,
      roomName: room.name,
      code: clean,
      remote: false
    }
  }

  return {
    roomId: `room-${clean}`,
    roomName: `Joined: ${clean}`,
    code: clean,
    remote: false
  }
}
