import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createRoomInvite,
  inviteLink,
  listRoomInvites,
  mergeInvites,
  normalizeInvite,
  regenerateRoomInvite,
  revokeRoomInvite
} from '../src/lib/chat/invites.js'

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body
})

test('invite links target the join extension with an encoded code', () => {
  assert.equal(inviteLink('https://atoll.chat', 'ABC 123'), 'https://atoll.chat/app/?rail=core.join&detail=join&id=ABC%20123')
  assert.equal(inviteLink('https://atoll.chat/', 'X'), 'https://atoll.chat/app/?rail=core.join&detail=join&id=X')
})

test('invites normalize from create and list shapes', () => {
  assert.deepEqual(normalizeInvite({
    id: 'inv-1', code: 'ABC', max_uses: 10, current_uses: 2, expires_at: '2026-07-01T00:00:00Z'
  }), {
    id: 'inv-1',
    code: 'ABC',
    maxUses: 10,
    currentUses: 2,
    expiresAt: '2026-07-01T00:00:00Z',
    revokedAt: null,
    createdAt: null
  })
  // List rows have no code.
  assert.equal(normalizeInvite({ id: 'inv-2', max_uses: 5 }).code, null)
})

test('merging keeps session codes and drops revoked invites', () => {
  const known = [
    { id: 'inv-1', code: 'KEEP', copied: true },
    { id: 'inv-2', code: 'GONE' }
  ]
  const listed = [
    { id: 'inv-1', max_uses: 10, current_uses: 3 },
    { id: 'inv-2', revoked_at: '2026-07-01T00:00:00Z' },
    { id: 'inv-3', max_uses: 1 }
  ]
  const merged = mergeInvites(listed, known)
  assert.deepEqual(merged.map((invite) => invite.id), ['inv-1', 'inv-3'])
  assert.equal(merged[0].code, 'KEEP')
  assert.equal(merged[0].currentUses, 3)
  // Session-only invites survive when the server did not list them.
  assert.equal(mergeInvites([], [{ id: 'inv-offline', code: 'LOCAL' }]).length, 1)
})

test('list, create and revoke use the documented endpoints', async () => {
  const calls = []
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.endsWith('/invites') && options.method === 'POST') {
      return jsonResponse({ id: 'inv-9', code: 'NEW', max_uses: 10, current_uses: 0 }, { status: 201 })
    }
    if (url.endsWith('/invites')) {
      return jsonResponse({ invites: [{ id: 'inv-1', max_uses: 10, current_uses: 1 }] })
    }
    return { ok: true, status: 204, json: async () => ({}) }
  }

  const listed = await listRoomInvites('room-1', { token: 't', fetchFn })
  assert.deepEqual(listed.map((invite) => invite.id), ['inv-1'])

  const created = await createRoomInvite('room-1', { token: 't', fetchFn })
  assert.equal(created.code, 'NEW')

  const revoked = await revokeRoomInvite('room-1', 'inv-1', { token: 't', fetchFn })
  assert.deepEqual(revoked, { ok: true, status: 204, code: '' })

  assert.deepEqual(calls.map((call) => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/rooms/room-1/invites'],
    ['POST', '/api/v1/rooms/room-1/invites'],
    ['DELETE', '/api/v1/rooms/room-1/invites/inv-1']
  ])
  assert.equal(calls[1].options.headers.authorization, 'Bearer t')
})

test('failures surface the status and server error code', async () => {
  const denied = async () => jsonResponse({ error: 'forbidden' }, { ok: false, status: 403 })
  await assert.rejects(createRoomInvite('room-1', { fetchFn: denied }), (error) => {
    assert.equal(error.status, 403)
    assert.equal(error.code, 'forbidden')
    return true
  })
  await assert.rejects(listRoomInvites('room-1', { fetchFn: denied }), (error) => error.status === 403)
  assert.deepEqual(await revokeRoomInvite('room-1', 'inv-1', { fetchFn: denied }), {
    ok: false,
    status: 403,
    code: 'forbidden'
  })
})

test('regenerating creates the replacement before revoking the old invite', async () => {
  const order = []
  const fetchFn = async (url, options = {}) => {
    order.push(`${options.method ?? 'GET'} ${url}`)
    if (options.method === 'POST') return jsonResponse({ id: 'inv-new', code: 'NEW' }, { status: 201 })
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const result = await regenerateRoomInvite('room-1', 'inv-old', { fetchFn })
  assert.equal(result.created.code, 'NEW')
  assert.equal(result.revoked, true)
  assert.deepEqual(order, [
    'POST /api/v1/rooms/room-1/invites',
    'DELETE /api/v1/rooms/room-1/invites/inv-old'
  ])

  // A failed create leaves the old invite alone.
  const failing = async (url, options = {}) => {
    order.push(`${options.method} ${url}`)
    return jsonResponse({ error: 'boom' }, { ok: false, status: 500 })
  }
  order.length = 0
  await assert.rejects(regenerateRoomInvite('room-1', 'inv-old', { fetchFn: failing }))
  assert.deepEqual(order, ['POST /api/v1/rooms/room-1/invites'])
})
