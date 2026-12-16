import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filterVoices, visibleRange } from '../src/lib/settings/voice-list.js'

const voices = [
  { name: '' },
  { name: 'Google US English' },
  { name: 'Google UK English Male' },
  { name: 'Amelie (French)' }
]

test('filterVoices matches a case-insensitive name substring', () => {
  assert.equal(filterVoices(voices, '').length, 4)
  assert.deepEqual(filterVoices(voices, 'english').map((v) => v.name), ['Google US English', 'Google UK English Male'])
  assert.deepEqual(filterVoices(voices, 'AMEL').map((v) => v.name), ['Amelie (French)'])
  assert.deepEqual(filterVoices(voices, 'nothing'), [])
  assert.deepEqual(filterVoices(null, 'x'), [])
})

test('visibleRange windows the rows for a scroll position with overscan', () => {
  // 14k rows, 32px each, scrolled 320px into a 240px viewport.
  assert.deepEqual(
    visibleRange({ count: 14000, rowHeight: 32, scrollTop: 320, viewportHeight: 240, overscan: 2 }),
    { start: 8, end: 21 }
  )
  // Clamped at the top and bottom.
  assert.deepEqual(visibleRange({ count: 5, rowHeight: 32, scrollTop: 0, viewportHeight: 240 }), { start: 0, end: 5 })
  assert.deepEqual(visibleRange({ count: 100, rowHeight: 32, scrollTop: 10000, viewportHeight: 240 }), { start: 310, end: 100 })
  assert.deepEqual(visibleRange({ count: 0, rowHeight: 32, scrollTop: 0, viewportHeight: 240 }), { start: 0, end: 0 })
})
