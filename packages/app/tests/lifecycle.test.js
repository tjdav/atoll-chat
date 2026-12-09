import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCapacitorLifecycle } from '../src/lib/lifecycle/capacitor.js'
import { createTauriLifecycle } from '../src/lib/lifecycle/tauri.js'
import { createWebLifecycle } from '../src/lib/lifecycle/web.js'

const createTarget = () => {
  const handlers = new Map()
  return {
    document: { hidden: false },
    addEventListener: (type, handler) => handlers.set(type, handler),
    handlers
  }
}

test('web lifecycle maps visibility, pagehide and pageshow', () => {
  const target = createTarget()
  const lifecycle = createWebLifecycle(target)
  const seen = []
  const controller = new AbortController()
  lifecycle.onForeground(() => seen.push('foreground'), controller.signal)
  lifecycle.onBackground(() => seen.push('background'))

  target.document.hidden = true
  target.handlers.get('visibilitychange')()
  target.document.hidden = false
  target.handlers.get('visibilitychange')()
  target.handlers.get('pagehide')()
  target.handlers.get('pageshow')()

  assert.deepEqual(seen, ['background', 'foreground', 'background', 'foreground'])
  assert.equal(lifecycle.currentState(), 'foreground')
  assert.equal(lifecycle.isForeground(), true)

  controller.abort()
  target.handlers.get('visibilitychange')()
  assert.equal(seen.length, 4, 'aborted listener is removed')
})

test('capacitor lifecycle tracks pause, resume and URL opens', () => {
  const handlers = new Map()
  const app = {
    addListener: (name, handler) => {
      handlers.set(name, handler)
      return Promise.resolve({ remove() {} })
    }
  }
  const urls = []
  const lifecycle = createCapacitorLifecycle({ app, onUrlOpen: (url) => urls.push(url) })
  const seen = []
  lifecycle.onForeground(() => seen.push('foreground'))
  lifecycle.onBackground(() => seen.push('background'))

  handlers.get('pause')()
  assert.equal(lifecycle.isForeground(), false)
  handlers.get('resume')()
  assert.equal(lifecycle.isForeground(), true)
  handlers.get('appStateChange')({ isActive: false })
  handlers.get('appUrlOpen')({ url: 'atoll://app/chat/r1' })

  assert.deepEqual(seen, ['background', 'foreground', 'background'])
  assert.deepEqual(urls, ['atoll://app/chat/r1'])
  assert.equal(lifecycle.currentState(), 'background')
})

test('tauri lifecycle follows window focus', async () => {
  let onFocus = null
  const lifecycle = createTauriLifecycle({
    currentWindow: {
      onFocusChanged: (handler) => { onFocus = handler },
      isFocused: async () => true
    }
  })
  const seen = []
  lifecycle.onForeground(() => seen.push('foreground'))
  lifecycle.onBackground(() => seen.push('background'))

  onFocus({ payload: false })
  onFocus({ payload: true })

  assert.deepEqual(seen, ['background', 'foreground'])
  assert.equal(lifecycle.currentState(), 'foreground')
})
