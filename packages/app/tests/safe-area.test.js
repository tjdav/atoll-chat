import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SAFE_AREA_INSETS_EVENT,
  applySafeAreaInsets,
  startSafeAreaSync
} from '../src/lib/platform/safe-area.js'

const makeDocument = () => {
  const properties = new Map()
  return {
    properties,
    documentElement: {
      style: {
        setProperty: (name, value) => properties.set(name, value)
      }
    }
  }
}

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

test('safe-area insets apply active native values to the root tokens', () => {
  const doc = makeDocument()
  const applied = applySafeAreaInsets(doc, {
    active: true,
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

  // Inactive payloads must not overwrite the CSS env() defaults.
  assert.equal(applySafeAreaInsets(doc, { active: false, bottom: 32 }), null)
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '48px')
})

test('safe-area sync reads native insets, follows changes and removes its listener', async () => {
  const doc = makeDocument()
  const events = []
  let listener = null
  let removed = false
  class FakeCustomEvent {
    constructor (type, init = {}) {
      this.type = type
      this.detail = init.detail
    }
  }
  const plugin = {
    getInsets: async () => ({ active: true, top: 24, right: 0, bottom: 48, left: 0 }),
    addListener: async (name, callback) => {
      assert.equal(name, 'insetsChanged')
      listener = callback
      return { remove: () => { removed = true } }
    }
  }
  const win = {
    Capacitor: { Plugins: { SafeArea: plugin } },
    CustomEvent: FakeCustomEvent,
    dispatchEvent: (event) => events.push(event)
  }

  const controller = startSafeAreaSync({ windowRef: win, documentRef: doc })
  await flush()
  assert.equal(doc.properties.get('--safe-area-inset-top'), '24px')
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '48px')
  assert.equal(events.length, 1)
  assert.equal(events[0].type, SAFE_AREA_INSETS_EVENT)
  assert.equal(events[0].detail.bottom, 48)

  listener({ active: true, top: 24, right: 0, bottom: 24, left: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '24px')
  assert.equal(events.length, 2)

  // An inactive event leaves the last applied values intact.
  listener({ active: false, bottom: 0 })
  assert.equal(doc.properties.get('--safe-area-inset-bottom'), '24px')

  controller.stop()
  await flush()
  assert.equal(removed, true)
})

test('safe-area sync is a no-op when the native plugin is unavailable', () => {
  const doc = makeDocument()
  const controller = startSafeAreaSync({ windowRef: {}, documentRef: doc })
  assert.equal(controller.apply({ active: true, bottom: 48 }), null)
  assert.equal(controller.refresh(), null)
  assert.equal(controller.getLastInsets(), null)
  assert.equal(doc.properties.size, 0)
  controller.stop()
})
