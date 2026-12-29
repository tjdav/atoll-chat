import assert from 'node:assert/strict'
import { test } from 'node:test'

import routerPlugin from '../src/plugins/router-plugin.js'

test('dismissing an overlay restores the route it was presented from', async () => {
  const router = (await routerPlugin.client.context({}))({})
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
