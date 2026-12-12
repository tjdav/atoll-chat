import assert from 'node:assert/strict'
import { test } from 'node:test'

import { roomContext } from '../src/lib/contexts/room.js'
import { themeContext } from '../src/lib/contexts/theme.js'

test('room and theme contexts are stable, distinct identifiers', async () => {
  assert.equal(roomContext, 'atoll:room')
  assert.equal(themeContext, 'atoll:theme')
  assert.notEqual(roomContext, themeContext)

  // Contexts are opaque keys: re-importing yields the same identifier.
  const { roomContext: again } = await import('../src/lib/contexts/room.js')
  assert.equal(again, roomContext)
})
