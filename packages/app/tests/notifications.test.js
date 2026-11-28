import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { registerInlineReplyHandler } from '../src/lib/android-inline-reply.js'
import notificationRouterPlugin from '../src/plugins/notification-router-plugin.js'

const router = () => notificationRouterPlugin.client.context({})({})

test('notification categories carry the documented borders and durations', () => {
  const api = router()
  assert.equal(api.categories().message.durationMs, 5000)
  assert.equal(api.categories().mention.durationMs, 10000)
  assert.equal(api.categories().call.durationMs, null)
  assert.equal(api.present({ category: 'mention', title: 'Alice mentioned you' }).style.border, 'accent')
  assert.equal(api.route({}), 'message')
})

test('inline reply bridge forwards REPLY_FROM_NOTIFICATION into JS', () => {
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

test('service worker posts read-state with the IndexedDB session token', () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  assert.match(source, /readSessionToken/)
  assert.match(source, /\/api\/v1\/users\/me\/read-state/)
  assert.match(source, /authorization/)
  assert.match(source, /MARK_AS_READ/)
})
