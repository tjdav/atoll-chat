import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.document ??= {
  documentElement: { dataset: {}, style: {} },
  querySelectorAll: () => []
}

import settingsPlugin from '../src/plugins/settings-plugin.js'
import preferencesPlugin from '../src/plugins/preferences-plugin.js'

const settings = async () => {
  const preferences = (await preferencesPlugin.client.context(testContext({})))(testContext({}))
  const api = (await settingsPlugin.client.context(testContext({})))(testContext({ preferences }))
  return { api, preferences }
}

test('settings plugin writes app: keys only', async () => {
  const { api } = await settings()
  api.set('theme', 'dark')
  assert.equal(api.get('theme'), 'dark')
  assert.deepEqual(api.list(), ['app:theme'])
  assert.throws(() => api.set('_system:theme', 'dark'), /only writes app: keys/)
  assert.throws(() => api.set('ext:demo:theme', 'dark'), /only writes app: keys/)
})

test('settings subscriptions honour abort signals', async () => {
  const { api } = await settings()
  const controller = new AbortController()
  const seen = []
  api.subscribe('fontSize', (value) => seen.push(value), controller.signal)
  api.set('fontSize', 'large')
  controller.abort()
  api.set('fontSize', 'small')
  assert.deepEqual(seen, ['large'])
})

test('settings forwards preference notifications exactly once', async () => {
  const { api, preferences } = await settings()
  const seen = []
  api.subscribe('fontSize', (value) => seen.push(value))

  // Written through the facade: only preferences notifies.
  api.set('fontSize', 'large')
  // Decrypted after the view mounted: preferences replays it to subscribers.
  preferences.set('app:fontSize', 'small')

  assert.deepEqual(seen, ['large', 'small'])
})
