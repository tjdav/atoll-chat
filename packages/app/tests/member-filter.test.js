import assert from 'node:assert/strict'
import { test } from 'node:test'

import { visibleMembers } from '../src/lib/chat/member-filter.js'

const members = [
  { user_id: 'u1', role: 'owner' },
  { user_id: 'u2', role: 'member' },
  { user_id: 'u3', role: 'member' }
]

test('blocked members are hidden', () => {
  const blocked = new Set(['u2'])
  assert.deepEqual(
    visibleMembers(members, (userId) => blocked.has(userId)).map((member) => member.user_id),
    ['u1', 'u3']
  )
})

test('without a block lookup every member is kept', () => {
  assert.equal(visibleMembers(members).length, 3)
  assert.deepEqual(visibleMembers(null), [])
})
