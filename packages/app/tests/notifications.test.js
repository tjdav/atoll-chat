import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { registerInlineReplyHandler } from '../src/lib/android-inline-reply.js'
import notificationRouterPlugin from '../src/plugins/notification-router-plugin.js'
import { playNotificationAlert } from '../src/lib/notifications/alert.js'

const router = async () => (await notificationRouterPlugin.client.context(testContext({})))(testContext({}))

test('notification categories carry the documented borders and durations', async () => {
  const api = await router()
  assert.equal(api.categories().message.durationMs, 5000)
  assert.equal(api.categories().mention.durationMs, 10000)
  assert.equal(api.categories().call.durationMs, null)
  assert.equal(api.present({ category: 'mention', title: 'Alice mentioned you' }).style.border, 'accent')
})

test('show enqueues a banner without mute or focus suppression', async () => {
  const api = await router()
  api.show({ id: 'member-removed:r1', roomId: 'r1', title: 'Removed', body: 'You were removed', category: 'member-change' })
  assert.deepEqual(api.banners().map((banner) => [banner.id, banner.category]), [['member-removed:r1', 'member-change']])
  assert.equal(api.show({ message: 'Extension notice' }).title, 'Extension notice')
  api.clear()
})

test('notifications are suppressed for blocked, own, muted and focused chats', async () => {
  const api = await router()
  const message = { roomId: 'r1', senderUserId: 'u2' }

  assert.equal(api.route(message, { blockedSenders: ['u2'] }).reason, 'blocked')
  assert.equal(api.route(message, { ownUserId: 'u2' }).reason, 'own')
  assert.equal(api.route(message, { mutedRooms: ['r1'] }).reason, 'muted')
  // Mentions still come through a muted room.
  const mention = api.route({ ...message, category: 'mention' }, { mutedRooms: ['r1'] })
  assert.equal(mention.action, 'banner')
  assert.equal(api.route(message, { appState: 'foreground', activeRoomId: 'r1' }).reason, 'focused')
  assert.equal(api.route(null).reason, 'empty')
})

test('foreground notifications queue as banners and expire', async (t) => {  t.mock.timers.enable({ apis: ['setTimeout'] })
  const api = await router()
  const seen = []
  api.onChange((banners) => seen.push(banners.length))

  const first = api.route({ id: 'n1', roomId: 'r1', senderUserId: 'u2' })
  assert.equal(first.action, 'banner')
  assert.deepEqual(api.banners().map((banner) => banner.id), ['n1'])

  for (let i = 0; i < 6; i += 1) api.route({ id: `n${i + 2}`, roomId: 'r1', senderUserId: 'u2' })
  assert.equal(api.banners().length, 5, 'queue is capped at five')
  assert.equal(api.banners().at(-1).id, 'n7')

  t.mock.timers.tick(5000)
  assert.equal(api.banners().length, 0, 'auto-dismissed')
  assert.ok(seen.length > 0)

  api.route({ id: 'manual', roomId: 'r1' })
  assert.equal(api.dismiss('manual'), true)
  assert.equal(api.dismiss('manual'), false)
  api.clear()
})

test('background notifications are pushed instead of bannered', async () => {
  const api = await router()
  const result = api.route({ id: 'n1', roomId: 'r1' }, { appState: 'background', backgroundedForMs: 45_000 })
  assert.equal(result.action, 'push')
})

test('background notifications wait 30 seconds before pushing', async () => {
  const api = await router()
  const message = { id: 'n1', roomId: 'r1' }
  assert.equal(api.route(message, { appState: 'background', backgroundedForMs: 5_000 }).reason, 'recently-backgrounded')
  assert.equal(api.route(message, { appState: 'background', backgroundedForMs: 29_999 }).action, 'suppress')
  assert.equal(api.route(message, { appState: 'background', backgroundedForMs: 30_000 }).action, 'push')
  assert.equal(api.banners().length, 0)
})

test('inline reply bridge forwards REPLY_FROM_NOTIFICATION into JS', async () => {
  const listeners = new Map()
  globalThis.window = {
    addEventListener: (type, callback) => listeners.set(type, callback)
  }
  try {
    const replies = []
    registerInlineReplyHandler((text) => replies.push(text))

    listeners.get('REPLY_FROM_NOTIFICATION')({ detail: { text: 'on my way' } })
    listeners.get('message')({ data: { type: 'REPLY_FROM_NOTIFICATION', text: 'later' } })
    listeners.get('message')({ data: { type: 'OTHER' } })

    assert.deepEqual(replies, ['on my way', 'later'])
  } finally {
    delete globalThis.window
  }
})

test('service worker posts read-state with the IndexedDB session token', async () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  assert.match(source, /readSessionToken/)
  assert.match(source, /\/api\/v1\/users\/me\/read-state/)
  assert.match(source, /authorization/)
  assert.match(source, /MARK_AS_READ/)
})

test('service worker renders pushes and focuses the app on click', async () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  assert.match(source, /addEventListener\('push'/)
  assert.match(source, /showNotification/)
  assert.match(source, /addEventListener\('notificationclick'/)
  assert.match(source, /openWindow/)
})

test('service worker offers a mark-read action for message pushes', async () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  assert.match(source, /action: 'mark-read'/)
  assert.match(source, /MARK_ROOM_READ/)
  assert.match(source, /postMessage/)
})

test('turning notifications off suppresses banners and pushes', async () => {
  const api = (await notificationRouterPlugin.client.context(testContext({})))(testContext({
    preferences: { get: (key) => (key === 'app:desktopNotifications' ? false : null) }
  }))
  assert.equal(api.route({ id: 'n1', roomId: 'r1' }, { appState: 'foreground' }).reason, 'notifications-off')
  assert.equal(api.route({ id: 'n2', roomId: 'r1' }, { appState: 'background', backgroundedForMs: 45_000 }).reason, 'notifications-off')
  assert.deepEqual(api.banners(), [])
})

test('notification alerts play bundled sounds and vibrate per category', () => {
  const vibrations = []
  const playedAudio = []
  class FakeAudio {
    constructor (src) {
      this.src = src
      this.loop = true
      this.preload = ''
      this.plays = 0
      playedAudio.push(this)
    }
    play () { this.plays += 1; return Promise.resolve() }
  }

  const mention = playNotificationAlert({
    category: 'mention',
    Audio: FakeAudio,
    vibrate: (pattern) => { vibrations.push(pattern); return true }
  })
  assert.deepEqual(mention, { sound: true, vibration: true })
  assert.deepEqual(vibrations, [[80, 40, 80]])
  assert.equal(playedAudio.at(-1).src, '/sounds/notification-mention.wav')
  assert.equal(playedAudio.at(-1).loop, false)
  assert.equal(playedAudio.at(-1).preload, 'auto')
  assert.equal(playedAudio.at(-1).plays, 1)

  playNotificationAlert({ category: 'message', Audio: FakeAudio, vibrate: () => true })
  assert.equal(playedAudio.at(-1).src, '/sounds/notification-message.wav')
  playNotificationAlert({ category: 'call', Audio: FakeAudio, vibrate: () => true })
  assert.equal(playedAudio.at(-1).src, '/sounds/ringtone-default.wav')

  const silent = playNotificationAlert({
    category: 'call',
    soundEnabled: false,
    vibrationEnabled: false,
    Audio: FakeAudio,
    vibrate: () => true
  })
  assert.deepEqual(silent, { sound: false, vibration: false })

  // Missing platform APIs are not an error.
  assert.deepEqual(playNotificationAlert({ Audio: null, vibrate: null }), { sound: false, vibration: false })
})
