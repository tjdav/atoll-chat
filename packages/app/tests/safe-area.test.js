import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SAFE_AREA_INSETS_EVENT,
  applySafeAreaInsets,
  startSafeAreaSync
} from '../src/lib/platform/safe-area.js'

const makeDocument = () => {
  const properties = new Map()
  const target = new EventTarget()
  return {
    properties,
    visibilityState: 'visible',
    documentElement: {
      style: {
        setProperty: (name, value) => properties.set(name, value)
      }
    },
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: (event) => target.dispatchEvent(event)
  }
}

const makeWindow = (events) => {
  const target = new EventTarget()
  class FakeCustomEvent {
    constructor (type, init = {}) {
      this.type = type
      this.detail = init.detail
    }
  }
  return {
    target,
    windowRef: {
      CustomEvent: FakeCustomEvent,
      dispatchEvent: (event) => {
        events.push(event)
        if (event instanceof Event) target.dispatchEvent(event)
      },
      addEventListener: target.addEventListener.bind(target)
    }
  }
}

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

test('safe-area insets apply native values authoritatively to the root tokens', () => {
  const doc = makeDocument()
  const applied = applySafeAreaInsets(doc, {
    top: 24.4,
    right: 0,
    bottom: 48,
    left: -3
  })
  assert.deepEqual(applied, { top: 24, right: 0, bottom: 48, left: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-top'), '24px')
  assert.equal(doc.properties.get('--safe-area-inset-right'), '0px')
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '48px')
  assert.equal(doc.properties.get('--safe-area-inset-left'), '0px')

  // Native zero overlap is authoritative too; it must clear previous values.
  const zeroed = applySafeAreaInsets(doc, { active: false, top: 0, right: 0, bottom: 0, left: 0 })
  assert.deepEqual(zeroed, { top: 0, right: 0, bottom: 0, left: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '0px')
  assert.equal(applySafeAreaInsets(doc, null), null)
})

test('safe-area sync reads native insets, follows changes and removes its listener', async () => {
  const doc = makeDocument()
  const events = []
  let listener = null
  let removed = false
  const plugin = {
    getInsets: async () => ({ active: true, top: 24, right: 0, bottom: 48, left: 0 }),
    addListener: async (name, callback) => {
      assert.equal(name, 'insetsChanged')
      listener = callback
      return { remove: () => { removed = true } }
    }
  }
  const { windowRef } = makeWindow(events)
  windowRef.Capacitor = { Plugins: { SafeArea: plugin } }

  const controller = startSafeAreaSync({ windowRef, documentRef: doc })
  await flush()
  assert.equal(doc.properties.get('--safe-area-inset-top'), '24px')
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '48px')
  assert.equal(events.length, 1)
  assert.equal(events[0].type, SAFE_AREA_INSETS_EVENT)
  assert.equal(events[0].detail.bottom, 48)

  listener({ active: true, top: 24, right: 0, bottom: 24, left: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '24px')
  assert.equal(events.length, 2)

  // Native zero overlap clears the previous value instead of keeping it stale.
  listener({ active: false, top: 0, right: 0, bottom: 0, left: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '0px')
  assert.equal(events.length, 3)

  controller.stop()
  await flush()
  assert.equal(removed, true)
})

test('safe-area sync refreshes on focus and visibility changes', async () => {
  const doc = makeDocument()
  const events = []
  let bottom = 48
  let calls = 0
  const plugin = {
    getInsets: async () => {
      calls += 1
      return { active: bottom > 0, top: 24, right: 0, bottom, left: 0 }
    },
    addListener: async () => ({ remove: () => {} })
  }
  const { target, windowRef } = makeWindow(events)
  windowRef.Capacitor = { Plugins: { SafeArea: plugin } }

  const controller = startSafeAreaSync({ windowRef, documentRef: doc })
  await flush()
  assert.equal(calls, 1)
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '48px')

  bottom = 24
  target.dispatchEvent(new Event('focus'))
  await flush()
  assert.equal(calls, 2)
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '24px')

  bottom = 0
  doc.visibilityState = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(calls, 3)
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '0px')

  doc.visibilityState = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(calls, 3)

  controller.stop()
  target.dispatchEvent(new Event('focus'))
  await flush()
  assert.equal(calls, 3)
})

test('safe-area sync is a no-op when the native plugin is unavailable', () => {
  const doc = makeDocument()
  const controller = startSafeAreaSync({ windowRef: {}, documentRef: doc })
  assert.equal(controller.apply({ bottom: 48 }), null)
  assert.equal(controller.refresh(), null)
  assert.equal(controller.getLastInsets(), null)
  assert.equal(doc.properties.size, 0)
  controller.stop()
})
