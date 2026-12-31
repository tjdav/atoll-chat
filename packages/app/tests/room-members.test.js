import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  demoteMember,
  displayNameFor,
  fetchRoomMembers,
  groupMembers,
  kickMember,
  normalizeMember,
  ownRole,
  placeholderName,
  promoteMember
} from '../src/lib/chat/room-members.js'

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body
})

test('unknown names fall back to @last6 of the user id', () => {
  assert.equal(placeholderName('abcdefghij'), '@efghij')
  assert.equal(placeholderName('abc'), '@abc')
  assert.equal(placeholderName(''), '@member')
  assert.equal(placeholderName(null), '@member')
})

test('members normalize users, bots, unknown roles and duplicates', () => {
  const user = normalizeMember({ type: 'user', user_id: 'u-alice', role: 'owner', joined_at: '2026-01-01' })
  assert.equal(user.key, 'user:u-alice')
  assert.equal(user.role, 'owner')
  assert.equal(user.isBot, false)

  const weird = normalizeMember({ user_id: 'u-bob', role: 'admin' })
  assert.equal(weird.role, 'member')

  const bot = normalizeMember({ type: 'bot', bot_id: 'b-1', display_name: 'Helper', handle: 'helper' })
  assert.equal(bot.key, 'bot:b-1')
  assert.equal(bot.role, 'bot')
  assert.equal(bot.isBot, true)
  assert.equal(bot.handle, 'helper')
  assert.equal(bot.displayName, 'Helper')
  assert.equal(normalizeMember({ user_id: 'u-handle', handle: 'ignored' }).handle, '')

  // A missing id still yields a stable, unique key per position.
  assert.equal(normalizeMember({}, 3).key, 'user:unknown-3')
})

test('display names prefer nicknames, then learned peer names, then server names', () => {
  const member = normalizeMember({ user_id: 'u-alice', display_name: 'Alice' })
  assert.equal(displayNameFor(member, { nickname: 'Captain', peerName: 'Alice M.' }), 'Captain')
  assert.equal(displayNameFor(member, { peerName: 'Alice M.' }), 'Alice M.')
  assert.equal(displayNameFor(member, { peerName: '   ' }), 'Alice')
  assert.equal(displayNameFor(member), 'Alice')
  assert.equal(displayNameFor(normalizeMember({ user_id: 'u-bob' })), '@u-bob')
  assert.equal(displayNameFor(normalizeMember({ user_id: 'u-bob' }), { selfId: 'u-bob' }), 'You')
  assert.equal(displayNameFor(null), '')
})

test('ownRole reads the self row and falls back when self is not listed', () => {
  const members = [
    normalizeMember({ user_id: 'u-a', role: 'owner' }),
    normalizeMember({ user_id: 'u-b', role: 'moderator' })
  ]
  assert.equal(ownRole(members, 'u-b'), 'moderator')
  assert.equal(ownRole(members, 'u-missing', 'member'), 'member')
  assert.equal(ownRole(members, null), null)
})

test('groupMembers orders owners, moderators, members and bots', () => {
  const members = [
    normalizeMember({ user_id: 'u-m', role: 'member' }),
    normalizeMember({ type: 'bot', bot_id: 'b-1', display_name: 'Bot' }),
    normalizeMember({ user_id: 'u-a', role: 'owner' }),
    normalizeMember({ user_id: 'u-b', role: 'moderator' })
  ]
  assert.deepEqual(groupMembers(members).map((group) => group.role), ['owner', 'moderator', 'member', 'bot'])
  assert.deepEqual(groupMembers([]), [])
})

test('fetchRoomMembers follows the cursor, sends auth and merges pages', async () => {
  const calls = []
  const pages = {
    '': { members: [{ type: 'user', user_id: 'u-a', role: 'owner' }], next_cursor: 'c1' },
    c1: { members: [{ type: 'user', user_id: 'u-b', role: 'member' }], next_cursor: null }
  }
  const fetchFn = async (url, options) => {
    calls.push({ url, options })
    const cursor = new URL(url, 'http://x').searchParams.get('cursor') ?? ''
    return jsonResponse(pages[cursor])
  }

  const { members, truncated } = await fetchRoomMembers('room-1', { token: 't', fetchFn })
  assert.equal(truncated, false)
  assert.deepEqual(members.map((member) => member.userId), ['u-a', 'u-b'])
  assert.equal(calls.length, 2)
  assert.match(calls[0].url, /\/api\/v1\/rooms\/room-1\/members\?limit=200$/)
  assert.match(calls[1].url, /cursor=c1/)
  assert.equal(calls[0].options.headers.authorization, 'Bearer t')
})

test('fetchRoomMembers accepts a bare array body and stops on a repeated cursor', async () => {
  let calls = 0
  const fetchFn = async () => {
    calls += 1
    return jsonResponse({ members: [{ user_id: `u-${calls}` }], next_cursor: 'same' })
  }
  const { members } = await fetchRoomMembers('r', { fetchFn })
  assert.deepEqual(members.map((member) => member.userId), ['u-1', 'u-2'])
  assert.equal(calls, 2)

  const bare = await fetchRoomMembers('r', { fetchFn: async () => jsonResponse([{ user_id: 'u-x' }]) })
  assert.deepEqual(bare.members.map((member) => member.userId), ['u-x'])
})

test('fetchRoomMembers guards page count and reports truncation', async () => {
  let calls = 0
  const fetchFn = async () => {
    calls += 1
    return jsonResponse({ members: [{ user_id: `u-${calls}` }], next_cursor: `c${calls}` })
  }
  const { members, truncated } = await fetchRoomMembers('r', { fetchFn, maxPages: 3 })
  assert.equal(calls, 3)
  assert.equal(truncated, true)
  assert.equal(members.length, 3)
})

test('fetchRoomMembers surfaces the HTTP status', async () => {
  const fetchFn = async () => jsonResponse({ error: 'forbidden' }, { ok: false, status: 403 })
  await assert.rejects(fetchRoomMembers('r', { token: 't', fetchFn }), (error) => {
    assert.equal(error.status, 403)
    return true
  })
  assert.deepEqual(await fetchRoomMembers('', { fetchFn }), { members: [], truncated: false })
})

test('kick, promote and demote use the documented endpoints and error codes', async () => {
  const calls = []
  const okFetch = async (url, options) => {
    calls.push({ url, options })
    return { ok: true, status: 204, json: async () => ({}) }
  }
  assert.deepEqual(await kickMember('room-1', 'u-bob', { token: 't', fetchFn: okFetch }), {
    ok: true,
    status: 204,
    code: ''
  })
  assert.deepEqual(await promoteMember('room-1', 'u-bob', { token: 't', fetchFn: okFetch }), {
    ok: true,
    status: 204,
    code: ''
  })
  assert.deepEqual(await demoteMember('room-1', 'u-bob', { token: 't', fetchFn: okFetch }), {
    ok: true,
    status: 204,
    code: ''
  })
  assert.deepEqual(calls.map((call) => [call.options.method, call.url]), [
    ['DELETE', '/api/v1/rooms/room-1/members/u-bob'],
    ['POST', '/api/v1/rooms/room-1/members/u-bob/promote'],
    ['POST', '/api/v1/rooms/room-1/members/u-bob/demote']
  ])
  assert.equal(calls[0].options.headers.authorization, 'Bearer t')

  const denied = await kickMember('room-1', 'u-bob', {
    fetchFn: async () => jsonResponse({ error: 'forbidden' }, { ok: false, status: 403 })
  })
  assert.deepEqual(denied, { ok: false, status: 403, code: 'forbidden' })
})
