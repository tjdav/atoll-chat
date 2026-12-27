import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DIRECT_MEMBER_COUNT,
  MAX_ROOM_NAME_LENGTH,
  defaultRoomName,
  isDirectRoom,
  memberLabel,
  resolveRoomName,
  sanitizeRoomName
} from '../src/lib/chat/room-create.js'

test('room names are trimmed, collapsed and capped', () => {
  assert.equal(sanitizeRoomName('  Design   Team  '), 'Design Team')
  assert.equal(sanitizeRoomName(null), '')
  assert.equal(sanitizeRoomName('   '), '')
  const long = sanitizeRoomName('x'.repeat(MAX_ROOM_NAME_LENGTH + 20))
  assert.equal(long.length, MAX_ROOM_NAME_LENGTH)
})

test('direct room sizes follow the spec threshold', () => {
  assert.equal(DIRECT_MEMBER_COUNT, 2)
  assert.equal(isDirectRoom(2), true)
  assert.equal(isDirectRoom(1), false)
  assert.equal(isDirectRoom(3), false)
  assert.equal(isDirectRoom(6), false)
})

test('member labels prefer known display names and fall back to usernames', () => {
  assert.equal(memberLabel('Alex Morgan', 'alex'), 'Alex Morgan')
  assert.equal(memberLabel('', 'alex'), 'alex')
  assert.equal(memberLabel(null, ' alex '), 'alex')
})

test('default names use one peer, two names, then a count including self', () => {
  // A single peer is a 1:1 conversation: their name alone.
  assert.equal(defaultRoomName(['Alex']), 'Alex')
  // Two peers: both names, no count.
  assert.equal(defaultRoomName(['Alex', 'Bob']), 'Alex + Bob')
  // Three peers + self = four participants: count is +2.
  assert.equal(defaultRoomName(['Alex', 'Bob', 'Carol']), 'Alex + Bob + 2')
  // Four peers + self: +3, and the count keeps growing.
  assert.equal(defaultRoomName(['Alex', 'Bob', 'Carol', 'Dave']), 'Alex + Bob + 3')
  // Duplicates and blanks are ignored.
  assert.equal(defaultRoomName(['Alex', ' Alex ', '', null]), 'Alex')
  assert.equal(defaultRoomName([]), '')
})

test('resolveRoomName snapshots the default, respects custom names and ignores them for direct rooms', () => {
  assert.equal(resolveRoomName({ memberNames: ['Alex'], fallback: 'New room' }), 'Alex')
  assert.equal(resolveRoomName({ customName: 'Design Team', memberNames: ['Alex', 'Bob'], fallback: 'New room' }), 'Design Team')
  assert.equal(resolveRoomName({ customName: '   ', memberNames: ['Alex', 'Bob'], fallback: 'New room' }), 'Alex + Bob')
  assert.equal(resolveRoomName({ memberNames: [], fallback: 'New room' }), 'New room')
  // A direct room is always named after the peer, even if a hidden custom value exists.
  assert.equal(resolveRoomName({ customName: 'Design Team', memberNames: ['Alex'], direct: true, fallback: 'New room' }), 'Alex')
})
