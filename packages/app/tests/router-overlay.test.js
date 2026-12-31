import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import routerPlugin from '../src/plugins/router-plugin.js'

test('dismissing an overlay restores the route it was presented from', async () => {
  const router = (await routerPlugin.client.context(testContext({})))(testContext({}))
  router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id: 'room-1', params: { roomId: 'room-1' } })
  assert.equal(router.getRoute().id, 'room-1')

  // Overlay-local ids live in params so the chat room route stays intact.
  router.present({ route: 'media-viewer', params: { roomId: 'room-1', mediaId: 'attachment-1' } })
  assert.equal(router.getRoute().overlay, 'media-viewer')
  assert.equal(router.getRoute().id, 'room-1')
  assert.equal(router.getRoute().params.mediaId, 'attachment-1')

  router.dismiss()
  const restored = router.getRoute()
  assert.equal(restored.overlay, null)
  assert.equal(restored.id, 'room-1')
  assert.equal(restored.detail, 'chat')
  assert.equal(restored.params.roomId, 'room-1')
})

test('present and dismiss can replace the current history entry', async () => {
  const fakeHistory = {
    pushes: 0,
    replaces: 0,
    pushState() { this.pushes += 1 },
    replaceState() { this.replaces += 1 },
    back() {}
  }
  const historyDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'history')
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'history', { value: fakeHistory, configurable: true })
  Object.defineProperty(globalThis, 'location', { value: { pathname: '/app/', search: '' }, configurable: true })
  try {
    const router = (await routerPlugin.client.context(testContext({})))(testContext({}))
    router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id: 'room-1' })
    router.present({ route: 'media-viewer', params: { mediaId: 'attachment-1' } })
    router.present({ route: 'media-viewer', params: { mediaId: 'attachment-2' }, replace: true })
    assert.equal(fakeHistory.pushes, 2)
    assert.equal(fakeHistory.replaces, 1)
    assert.equal(router.getRoute().params.mediaId, 'attachment-2')
    router.dismiss({ replace: true })
    assert.equal(fakeHistory.pushes, 2)
    assert.equal(fakeHistory.replaces, 2)
    assert.equal(router.getRoute().overlay, null)
  } finally {
    if (historyDescriptor) Object.defineProperty(globalThis, 'history', historyDescriptor)
    else delete globalThis.history
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor)
    else delete globalThis.location
  }
})
