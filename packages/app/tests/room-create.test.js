import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DIRECT_MEMBER_COUNT,
  MAX_ROOM_NAME_LENGTH,
  defaultRoomName,
  isDirectRoom,
  sanitizeRoomName,
  shouldNudge
} from '../src/lib/chat/room-create.js'

test('room names are trimmed, collapsed and capped', () => {
  assert.equal(sanitizeRoomName('  Design   Team  '), 'Design Team')
  assert.equal(sanitizeRoomName(null), '')
  assert.equal(sanitizeRoomName('   '), '')
  const long = sanitizeRoomName('x'.repeat(MAX_ROOM_NAME_LENGTH + 20))
  assert.equal(long.length, MAX_ROOM_NAME_LENGTH)
})

test('direct and nudged room sizes follow the spec thresholds', () => {
  assert.equal(DIRECT_MEMBER_COUNT, 2)
  assert.equal(isDirectRoom(2), true)
  assert.equal(isDirectRoom(1), false)
  assert.equal(isDirectRoom(3), false)
  assert.equal(shouldNudge(4), false)
  assert.equal(shouldNudge(5), true)
  assert.equal(shouldNudge(9), true)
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
