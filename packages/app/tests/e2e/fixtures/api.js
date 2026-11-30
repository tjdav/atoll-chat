import * as opaque from '@serenity-kit/opaque'

await opaque.ready

export function createFixtureState() {
  const serverSetup = opaque.server.createSetup()
  const records = new Map()
  const loginStates = new Map()
  const sessions = new Map()
  const rooms = new Map()
  const messages = new Map()
  const attachments = new Map()
  let sequence = 0

  return { serverSetup, records, loginStates, sessions, rooms, messages, attachments, next: () => ++sequence }
}

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

export async function installFixtures(page, state) {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const body = (request.headers()['content-type'] ?? '').includes('application/json')
      ? request.postDataJSON()
      : {}

    if (path === '/api/v1/capabilities' && method === 'GET') {
      return route.fulfill(json({
        version: '3.0.6', calling: true, call_max_participants: 9, sessions_enabled: true,
        max_sessions_per_room: 5, max_session_participants: 20, session_types: [],
        model_hosting_enabled: false, model_hosting_mode: 'none', stt_models_base_url: '',
        stt_default_model: '', tts_models_base_url: '', tts_default_model: '', tts_models: [],
        websocket: { url: 'ws://localhost:6001', protocol: 'ws', app_key: 'test', auth_endpoint: '/ws/auth' },
        client_events_enabled: true, altcha: { enabled: false, algorithm: 'PBKDF2/SHA-256', cost: 0 },
        storage_backend: 'fs', storage_presign_supported: true, storage_presign_max_ttl_seconds: 600,
        attachment_format: 'c2sp-v1', attachment_chunk_size: 16384,
        attachment_bucket_sizes: [65536, 524288, 4194304, 16777216, 33554432, 67108864, 134217728],
        attachment_accept_ranges: true, username_oprf_enabled: true, oprf_suite: 'ristretto255-SHA512',
        key_transparency_enabled: true, link_preview_proxy_enabled: true, safety_number_mode: 'warn',
        moderation_mode: 'messenger', edit_window_seconds: 900, reactions_per_message: 20,
        sync_event_retention_days: 30, threading_enabled: true, starred_items_per_user: 100,
        preferences_max_encrypted_bytes: 98304, extension_proxy_enabled: true,
        extension_proxy_max_request_bytes: 65536, extension_proxy_max_response_bytes: 1048576,
        extension_proxy_supports_streaming: false, push_vapid_public_key: null, extension_proxy_key: null
      }))
    }

    if (path === '/api/v1/auth/register/start') {
      const identifier = body.username_token ?? 'alice'
      const { registrationResponse } = opaque.server.createRegistrationResponse({
        serverSetup: state.serverSetup, userIdentifier: identifier, registrationRequest: body.registration_request
      })
      const registrationId = `reg-${state.next()}`
      state.records.set(registrationId, { identifier, response: registrationResponse })
      return route.fulfill(json({ registration_id: registrationId, registration_response: registrationResponse }))
    }

    if (path === '/api/v1/auth/register/finish') {
      const record = state.records.get(body.registration_id)
      if (!record) return route.fulfill(json({ error: 'invalid registration' }, 400))
      const userId = `user-${state.next()}`
      const token = `token-${userId}`
      state.sessions.set(token, userId)
      state.records.set(userId, body.registration_upload)
      state.records.set(record.identifier, body.registration_upload)
      return route.fulfill(json({
        user_id: userId, username_token: record.identifier, is_owner: state.sessions.size === 1,
        session_token: token, recovery_codes: Array.from({ length: 8 }, (_, index) => `CODE-${index + 1}`)
      }))
    }

    if (path === '/api/v1/auth/login/start') {
      const identifier = body.username_token ?? 'alice'
      const { loginResponse, serverLoginState } = opaque.server.startLogin({
        serverSetup: state.serverSetup,
        registrationRecord: state.records.get(identifier) ?? state.records.get('alice') ?? null,
        startLoginRequest: body.credential_request,
        userIdentifier: identifier
      })
      const loginId = `login-${state.next()}`
      state.loginStates.set(loginId, { identifier, serverLoginState })
      return route.fulfill(json({ login_id: loginId, credential_response: loginResponse }))
    }

    if (path === '/api/v1/auth/login/finish') {
      const entry = state.loginStates.get(body.login_id)
      if (!entry) return route.fulfill(json({ error: 'invalid login' }, 400))
      opaque.server.finishLogin({ serverLoginState: entry.serverLoginState, finishLoginRequest: body.credential_finalization })
      const userId = `user-${state.next()}`
      const token = `token-${userId}`
      state.sessions.set(token, userId)
      return route.fulfill(json({ session_token: token, user_id: userId, username_token: entry.identifier, device_id: 'device-1', is_owner: false, expires_at: '2030-01-01T00:00:00Z' }))
    }

    if (path === '/api/v1/auth/recover/start') {
      const identifier = body.lookup_token ?? 'alice'
      const { registrationResponse } = opaque.server.createRegistrationResponse({
        serverSetup: state.serverSetup, userIdentifier: identifier,
        registrationRequest: body.registration_request ?? opaque.client.startRegistration({ password: 'recovery' }).registrationRequest
      })
      return route.fulfill(json({
        recovery_session: `recover-${state.next()}`, registration_challenge: registrationResponse,
        expires_at: '2030-01-01T00:00:00Z'
      }))
    }

    if (path === '/api/v1/auth/recover/finish') {
      const token = `token-user-${state.next()}`
      state.sessions.set(token, 'user-1')
      return route.fulfill(json({ session_token: token, user_id: 'user-1' }))
    }

    if (path === '/api/v1/rooms' && method === 'GET') {
      return route.fulfill(json({ rooms: [...state.rooms.values()] }))
    }

    if (path === '/api/v1/rooms' && method === 'POST') {
      const room = {
        id: `room-${state.next()}`, name: 'Design Team', current_user_role: 'owner',
        member_count: 1, effective_max_file_size_bytes: 157286400, effective_message_retention_days: 30,
        created_at: '2026-01-01T00:00:00Z'
      }
      state.rooms.set(room.id, room)
      state.messages.set(room.id, [])
      return route.fulfill(json(room, 201))
    }

    const epochMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/epoch$/)
    if (epochMatch) return route.fulfill(json({ epoch: 1, sequence: 0 }))

    const messageMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/messages$/)
    if (messageMatch) {
      const roomId = messageMatch[1]
      const list = state.messages.get(roomId) ?? []
      if (method === 'GET') return route.fulfill(json({ messages: list, has_more: false, next_cursor: null }))
      const messageId = `message-${state.next()}`
      const message = {
        id: messageId,
        message_id: messageId,
        room_id: roomId, sender_type: 'user', sender_id: 'user-1',
        sender_client_id: body.sender_client_id ?? 'client-1', epoch: 1, seq: list.length + 1,
        content_type: body.content_type ?? 'text', edit_sequence: 0, read_by_count: 0,
        created_at: '2026-01-01T00:00:00Z', reactions: [], ciphertext: body.ciphertext
      }
      list.push(message)
      state.messages.set(roomId, list)
      return route.fulfill(json(message, 201))
    }

    if (path === '/api/v1/users/me/read-state') {
      return route.fulfill(json({ ok: true }))
    }

    const uploadMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/attachments$/)
    if (uploadMatch && method === 'POST') {
      const id = `attachment-${state.next()}`
      const view = {
        id, uploader_id: 'user-1', storage_backend: 'fs', padded_size: 65536,
        plaintext_size: 65536, encrypted_size: 65656, chunk_size: 16384, chunk_count: 4,
        nonce_prefix: 'AAAAAAAAAA', base_counter: 0, content_type: 'application/octet-stream',
        created_at: '2026-01-01T00:00:00Z'
      }
      state.attachments.set(id, view)
      return route.fulfill(json(view, 201))
    }

    const downloadMatch = path.match(/^\/api\/v1\/attachments\/([^/]+)$/)
    if (downloadMatch && method === 'GET') {
      const view = state.attachments.get(downloadMatch[1])
      if (!view) return route.fulfill(json({ error: 'not found' }, 404))
      const range = request.headers()['range']
      const payload = new Uint8Array(64).fill(7)
      return route.fulfill({
        status: range ? 206 : 200,
        contentType: 'application/octet-stream',
        headers: range ? { 'content-range': `bytes 0-63/64` } : {},
        body: Buffer.from(payload)
      })
    }

    if (path === '/api/v1/calls/turn-credentials') {
      return route.fulfill(json({ urls: ['stun:localhost:3478', 'turn:localhost:3478'], username: 'test', credential: 'secret', ttl: 3600 }))
    }

    const joinMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/calls\/([^/]+)\/join$/)
    if (joinMatch) {
      return route.fulfill(json({ call_id: joinMatch[2], ice_servers: [{ urls: ['stun:localhost:3478'], username: 'test', credential: 'secret' }] }))
    }

    const signalMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/calls\/([^/]+)\/signal$/)
    if (signalMatch) return route.fulfill(json({ delivered_to: 1 }))

    const leaveMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/calls\/([^/]+)\/leave$/)
    if (leaveMatch && method === 'POST') return route.fulfill({ status: 204, body: '' })

    const endMatch = path.match(/^\/api\/v1\/rooms\/([^/]+)\/calls\/([^/]+)\/end$/)
    if (endMatch) return route.fulfill(json({ call_id: endMatch[2], room_id: endMatch[1], initiator_id: 'user-1', started_at: '2026-01-01T00:00:00Z', ended_at: '2026-01-01T00:01:00Z' }))

    if (path === '/api/v1/users/me/sync') {
      return route.fulfill(json({ read_state: [], user_preferences: [], device_state: [], starred_items: [], bot_settings: [], max_seq: 1, full_resync_required: false }))
    }

    return route.fulfill(json({ error: `unhandled ${method} ${path}` }, 404))
  })
}
