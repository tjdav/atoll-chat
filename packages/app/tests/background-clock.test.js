import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBackgroundClock } from '../src/lib/lifecycle/background-clock.js'

const createHarness = ({ foreground = true, start = 1_000 } = {}) => {
  let isForeground = foreground
  let now = start
  const handlers = {}
  const clock = createBackgroundClock({
    isForeground: () => isForeground,
    subscribe: (onBackground, onForeground) => {
      handlers.background = onBackground
      handlers.foreground = onForeground
      return () => { handlers.disposed = true }
    },
    now: () => now
  })
  return {
    clock,
    handlers,
    advance: (ms) => { now += ms },
    setForeground: (value) => { isForeground = value }
  }
}

test('a foreground start reports no background time', () => {
  const { clock, advance } = createHarness()
  advance(5_000)
  assert.equal(clock.backgroundedFor(), 0)
  assert.equal(clock.isForeground(), true)
})

test('background time accumulates until foregrounding', () => {
  const { clock, handlers, advance, setForeground } = createHarness()
  handlers.background()
  advance(12_000)
  assert.equal(clock.backgroundedFor(), 12_000)
  // Repeated background events do not reset the start.
  handlers.background()
  advance(3_000)
  assert.equal(clock.backgroundedFor(), 15_000)

  setForeground(true)
  handlers.foreground()
  advance(9_000)
  assert.equal(clock.backgroundedFor(), 0)
})

test('starting in the background counts from construction and dispose unsubscribes', () => {
  const { clock, handlers, advance } = createHarness({ foreground: false })
  advance(4_000)
  assert.equal(clock.backgroundedFor(), 4_000)
  clock.dispose()
  assert.equal(handlers.disposed, true)
})
