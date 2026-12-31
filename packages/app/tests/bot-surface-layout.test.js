import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  DIALOG_SURFACE_KINDS,
  clampSurfacePosition,
  nextFocusTarget,
  normalizeSurfacePosition,
  surfacePositionPreferenceKey
} from '../src/lib/bot/surface-layout.js'

test('floating surface positions normalize, clamp to the viewport, and persist by identity', () => {
  assert.equal(
    surfacePositionPreferenceKey({ roomId: 'r1', botId: 'b1', surfaceId: 'float' }),
    'capsule:layout:r1:b1:float'
  )
  assert.deepEqual(normalizeSurfacePosition({ left: '120.4', top: 48.6 }), { left: 120, top: 49 })
  assert.deepEqual(normalizeSurfacePosition({ x: 10, y: 20 }), { left: 10, top: 20 })
  assert.equal(normalizeSurfacePosition({ left: 'bad', top: 1 }), null)
  assert.equal(normalizeSurfacePosition(null), null)

  assert.deepEqual(
    clampSurfacePosition({ left: -50, top: 900 }, { width: 300, height: 200, viewportWidth: 800, viewportHeight: 600 }),
    { left: 0, top: 400 }
  )
  assert.deepEqual(
    clampSurfacePosition({ left: 700, top: 20 }, { width: 300, height: 200, viewportWidth: 800, viewportHeight: 600 }),
    { left: 500, top: 20 }
  )
  // Viewports smaller than the surface pin it to the origin.
  assert.deepEqual(
    clampSurfacePosition({ left: 50, top: 50 }, { width: 300, height: 200, viewportWidth: 200, viewportHeight: 100 }),
    { left: 0, top: 0 }
  )
})

test('focus trap navigation wraps in both directions', () => {
  assert.deepEqual([...DIALOG_SURFACE_KINDS], ['modal', 'sheet', 'floating', 'popover'])
  const items = ['a', 'b', 'c']
  assert.equal(nextFocusTarget([], {}), -1)
  assert.equal(nextFocusTarget(items, { currentIndex: -1, backwards: false }), 0)
  assert.equal(nextFocusTarget(items, { currentIndex: -1, backwards: true }), 2)
  assert.equal(nextFocusTarget(items, { currentIndex: 0, backwards: false }), 1)
  assert.equal(nextFocusTarget(items, { currentIndex: 2, backwards: false }), 0)
  assert.equal(nextFocusTarget(items, { currentIndex: 0, backwards: true }), 2)
  assert.equal(nextFocusTarget(items, { currentIndex: 1, backwards: true }), 0)
})

test('capsule surface host wires keyboard focus trapping and persisted floating positions through the plugin', () => {
  const source = readFileSync(new URL('../src/components/bot/capsule-surface-host.html', import.meta.url), 'utf8')
  assert.match(source, /tabindex="-1"/)
  assert.match(source, /botId: \{ type: String/)
  assert.match(source, /capsule\.surfaceLayout/)
  assert.match(source, /focusableSelector/)
  assert.match(source, /nextFocusTarget/)
  assert.doesNotMatch(source, /import\([^)]*surface-layout\.js/)
  assert.match(source, /event\.key === 'Escape'/)
  assert.match(source, /event\.key !== 'Tab'/)
  assert.match(source, /positionPreferenceKey/)
  assert.match(source, /preferences\.set\(positionPreferenceKey\(\)/)
  const session = readFileSync(new URL('../src/lib/bot/capsule-surface-session.js', import.meta.url), 'utf8')
  assert.match(session, /setAttribute\('bot-id', model\.botId/)
  assert.match(session, /setAttribute\('kind', model\.surface\.kind/)
})
