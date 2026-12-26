import test from 'node:test'
import assert from 'node:assert/strict'
import { parseInviteCode, inspectInvite, joinRoomByInvite } from '../src/lib/invite-join.js'
import { ADMIN_SECTIONS, fetchAdminSection, updateAdminConfig, createAdminInvite, revokeAdminInvite } from '../src/lib/admin-api.js'

test('parseInviteCode extracts raw codes and deep-link URLs', () => {
  assert.equal(parseInviteCode('ATOLL-42'), 'ATOLL-42')
  assert.equal(parseInviteCode('https://chat.atoll.chat/join/INV-999'), 'INV-999')
  assert.equal(parseInviteCode('https://chat.atoll.chat/app/?rail=core.join&detail=join&id=ROOM-7'), 'ROOM-7')
})

test('inspectInvite and joinRoomByInvite call /api/v1/invites/{code} and /api/v1/rooms/join when authenticated', async () => {
  const calls = []
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts })
    if (url.startsWith('/api/v1/invites/')) {
      return { ok: true, status: 200, json: async () => ({ room_name: 'Founders', member_count: 5 }) }
    }
    if (url === '/api/v1/rooms/join') {
      return { ok: true, status: 200, json: async () => ({ room_id: 'room-founders', name: 'Founders' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const info = await inspectInvite('ATOLL-42', { fetchFn, token: 'tok-1' })
  assert.equal(info.valid, true)
  assert.equal(info.roomName, 'Founders')
  assert.equal(info.remote, true)

  const joined = await joinRoomByInvite('ATOLL-42', { fetchFn, token: 'tok-1' })
  assert.equal(joined.roomId, 'room-founders')
  assert.equal(calls[1].url, '/api/v1/rooms/join')
  assert.deepEqual(JSON.parse(calls[1].opts.body), { code: 'ATOLL-42' })
})

test('admin API helpers query /api/v1/admin/* endpoints and support config updates and invite creation', async () => {
  assert.equal(ADMIN_SECTIONS.length, 5)
  const calls = []
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts })
    return { ok: true, status: 200, json: async () => ({ ok: true, url }) }
  }

  const res = await fetchAdminSection('key-transparency', { fetchFn, token: 'admin-tok' })
  assert.equal(res.ok, true)
  assert.equal(res.endpoint, '/api/v1/admin/key-transparency')
  assert.equal(calls[0].opts.headers.authorization, 'Bearer admin-tok')

  await updateAdminConfig({ registration_open: false }, { fetchFn, token: 'admin-tok' })
  assert.equal(calls[1].url, '/api/v1/admin/config')
  assert.equal(calls[1].opts.method, 'PATCH')

  await createAdminInvite({ maxUses: 3, expiresInHours: 48 }, { fetchFn, token: 'admin-tok' })
  assert.equal(calls[2].url, '/api/v1/admin/invites')
  assert.equal(calls[2].opts.method, 'POST')

  const revoked = await revokeAdminInvite('inv/with spaces', { fetchFn, token: 'admin-tok' })
  assert.equal(revoked.revoked, true)
  assert.equal(calls[3].url, '/api/v1/admin/invites/inv%2Fwith%20spaces')
  assert.equal(calls[3].opts.method, 'DELETE')
  assert.equal(calls[3].opts.headers.authorization, 'Bearer admin-tok')
})
