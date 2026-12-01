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

  const authToken = token ?? globalThis.localStorage?.getItem?.('atoll_session_token') ?? null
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
export async function joinRoomByInvite(code, { fetchFn = globalThis.fetch, token = null, chat = null } = {}) {
  const clean = parseInviteCode(code)
  if (!clean) throw new Error('Invite code is required')

  const authToken = token ?? globalThis.localStorage?.getItem?.('atoll_session_token') ?? null
  if (authToken && typeof fetchFn === 'function') {
    const res = await fetchFn('/api/v1/rooms/join', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${authToken}`
      },
      body: JSON.stringify({ invite_code: clean })
    })
    if (!res.ok) {
      throw new Error(`Join failed with status ${res.status}`)
    }
    const data = await res.json().catch(() => ({}))
    return {
      roomId: data.room_id ?? data.id ?? `room-${clean}`,
      roomName: data.name ?? `Room ${clean}`,
      code: clean,
      remote: true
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
