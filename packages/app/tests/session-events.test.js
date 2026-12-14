import assert from 'node:assert/strict'
import { test } from 'node:test'

import { interpretSessionEvent } from '../src/lib/sessions/events.js'

test('a deleted joined session is torn down, other deletions only drop the record', () => {
  assert.deepEqual(
    interpretSessionEvent({ event: 'session.deleted', session_id: 's1', room_id: 'r1' }, { joinedSessionId: 's1' }),
    { kind: 'deleted', sessionId: 's1', joined: true }
  )
  assert.deepEqual(
    interpretSessionEvent({ event: 'session.deleted', session_id: 's2' }, { joinedSessionId: 's1' }),
    { kind: 'deleted', sessionId: 's2', joined: false }
  )
})

test('created and updated sessions refresh their room', () => {
  for (const event of ['session.created', 'session.updated']) {
    assert.deepEqual(
      interpretSessionEvent({ event, session_id: 's1', room_id: 'r1' }),
      { kind: 'refresh', sessionId: 's1', roomId: 'r1' }
    )
  }
  // Without a room id the caller cannot refresh; the id stays null.
  assert.deepEqual(
    interpretSessionEvent({ event: 'session.updated', session_id: 's1' }),
    { kind: 'refresh', sessionId: 's1', roomId: null }
  )
})

test('unknown or malformed events are ignored', () => {
  assert.deepEqual(interpretSessionEvent({ event: 'session.deleted' }), { kind: 'ignore' })
  assert.deepEqual(interpretSessionEvent({ event: 'session.signal', session_id: 's1' }), { kind: 'ignore' })
  assert.deepEqual(interpretSessionEvent(null), { kind: 'ignore' })
})
