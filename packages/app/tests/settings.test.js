import assert from 'node:assert/strict'
import { test } from 'node:test'

import settingsPlugin from '../src/plugins/settings-plugin.js'

const settings = () => settingsPlugin.client.context({})({})

test('settings plugin writes app: keys only', () => {
  const api = settings()
  api.set('theme', 'dark')
  assert.equal(api.get('theme'), 'dark')
  assert.deepEqual(api.list(), ['app:theme'])
  assert.throws(() => api.set('_system:theme', 'dark'), /only writes app: keys/)
  assert.throws(() => api.set('ext:demo:theme', 'dark'), /only writes app: keys/)
})

test('settings subscriptions honour abort signals', () => {
  const api = settings()
  const controller = new AbortController()
  const seen = []
  api.subscribe('fontSize', (value) => seen.push(value), controller.signal)
  api.set('fontSize', 'large')
  controller.abort()
  api.set('fontSize', 'small')
  assert.deepEqual(seen, ['large'])
})
