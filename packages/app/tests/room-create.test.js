import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DIRECT_MEMBER_COUNT,
  MAX_ROOM_NAME_LENGTH,
  buildMemberNameSnapshot,
  defaultRoomName,
  isDirectRoom,
  memberLabel,
  resolveRoomName,
  resolveRoomTitle,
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

test('member name snapshots trim usable ids and names', () => {
  assert.deepEqual(buildMemberNameSnapshot({
    self: { userId: ' bob123 ', name: ' Bob ' },
    members: [
      { userId: 'alice1', name: 'Alice' },
      { userId: '  ', name: 'Ignored' },
      { userId: 'carol1', name: '   ' }
    ]
  }), { bob123: 'Bob', alice1: 'Alice' })
})

test('direct room titles show the other participant for each viewer', () => {
  const metadata = {
    direct: true,
    name_auto: true,
    name: 'Alice',
    created_by: 'bob123',
    member_names: { bob123: 'Bob', alice1: 'Alice' }
  }
  assert.equal(resolveRoomTitle({ metadata, selfId: 'bob123' }), 'Alice')
  assert.equal(resolveRoomTitle({ metadata, selfId: 'alice1' }), 'Bob')
})

test('room title precedence prefers nicknames, then learned profile names, then snapshots', () => {
  const metadata = {
    direct: true,
    member_names: { bob123: 'Bob', alice1: 'Alice Snapshot' }
  }
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'bob123',
    peerNames: { alice1: 'Alice Profile' }
  }), 'Alice Profile')
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'bob123',
    peerNames: { alice1: 'Alice Profile' },
    nicknames: { alice1: 'Ally' }
  }), 'Ally')
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'alice1',
    peerNames: { bob123: 'Bobby' }
  }), 'Bobby')
})

test('legacy direct rooms never fall back to the recipients own name', () => {
  const metadata = { direct: true, name: 'Alice', created_by: 'bob123' }
  assert.equal(resolveRoomTitle({ metadata, selfId: 'bob123' }), 'Alice')
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'alice1',
    selfNames: ['Alice']
  }), '@bob123')
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'alice1',
    selfNames: ['Alice'],
    peerNames: { bob123: 'Bob' }
  }), 'Bob')
})

test('auto-named groups derive viewer-relative names while custom groups stay shared', () => {
  const metadata = {
    name_auto: true,
    name: 'Alice + Carol + 2',
    member_names: {
      bob123: 'Bob',
      alice1: 'Alice',
      carol1: 'Carol',
      dave12: 'Dave'
    }
  }
  // Three others + self = four participants: the count keeps the existing +2 semantics.
  assert.equal(resolveRoomTitle({ metadata, selfId: 'bob123' }), 'Alice + Carol + 2')
  assert.equal(resolveRoomTitle({ metadata, selfId: 'alice1' }), 'Bob + Carol + 2')
  assert.equal(resolveRoomTitle({
    metadata,
    selfId: 'alice1',
    peerNames: { bob123: 'Robert' },
    nicknames: { bob123: 'Bobby' }
  }), 'Bobby + Carol + 2')
  assert.equal(resolveRoomTitle({
    metadata: { name: 'Design Team', name_auto: false },
    selfId: 'bob123'
  }), 'Design Team')
})
