import assert from 'node:assert/strict'
import { test } from 'node:test'

import pushPlugin from '../src/plugins/push-plugin.js'

const encode = (bytes) => Buffer.from(bytes).toString('base64url')

const stubFetch = (responses = []) => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    return responses.shift() ?? new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

const withBrowserGlobals = async (run, { existing = false } = {}) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const listeners = new Map()
  let currentSubscription = null
  let unsubscribed = false

  const subscription = {
    endpoint: 'https://push.example/abc',
    toJSON: () => ({
      endpoint: 'https://push.example/abc',
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' }
    }),
    unsubscribe: async () => {
      unsubscribed = true
      return true
    }
  }
  const registration = {
    pushManager: {
      getSubscription: async () => (existing ? subscription : currentSubscription),
      subscribe: async (options) => {
        globalThis.__pushOptions = options
        currentSubscription = subscription
        return subscription
      }
    }
  }

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'test-agent',
      serviceWorker: {
        register: async () => registration,
        getRegistration: async () => registration,
        ready: Promise.resolve(registration),
        addEventListener: (type, handler) => listeners.set(type, handler),
        removeEventListener: (type) => listeners.delete(type)
      }
    }
  })
  globalThis.PushManager = class {}
  globalThis.Notification = { permission: 'granted', requestPermission: async () => 'granted' }

  try {
    return await run({ listeners, isUnsubscribed: () => unsubscribed })
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
    else delete globalThis.navigator
    delete globalThis.PushManager
    delete globalThis.Notification
    delete globalThis.__pushOptions
  }
}

test('web push subscribe registers the worker and stores the subscription', async () => {
  await withBrowserGlobals(async () => {
    const vapidKey = crypto.getRandomValues(new Uint8Array(65))
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({ id: 'sub-1' }), { status: 201, headers: { 'content-type': 'application/json' } })
    ])
    try {
      const api = (await pushPlugin.client.context({}))({
        auth: { getToken: () => 'token-1' },
        capabilities: { get: async () => ({ push_vapid_public_key: encode(vapidKey) }) }
      })

      assert.equal(api.supported(), true)
      assert.equal(api.permission(), 'granted')
      const result = await api.subscribe()
      assert.equal(result.id, 'sub-1')
      assert.deepEqual(globalThis.__pushOptions.applicationServerKey, vapidKey)
      assert.equal(globalThis.__pushOptions.userVisibleOnly, true)

      assert.equal(calls[0].url, '/api/v1/users/me/push-subscriptions')
      assert.equal(calls[0].options.headers.authorization, 'Bearer token-1')
      const body = JSON.parse(calls[0].options.body)
      assert.equal(body.platform, 'web')
      assert.equal(body.endpoint, 'https://push.example/abc')
      assert.equal(body.p256dh, 'p256dh-key')
      assert.equal(body.auth, 'auth-key')
    } finally {
      restore()
    }
  })
})

test('web push reports the current subscription state', async () => {
  await withBrowserGlobals(async () => {
    const api = (await pushPlugin.client.context({}))({})
    assert.equal(await api.subscription(), null)
  })
  await withBrowserGlobals(async () => {
    const api = (await pushPlugin.client.context({}))({})
    const current = await api.subscription()
    assert.equal(current.endpoint, 'https://push.example/abc')
    assert.equal(current.p256dh, 'p256dh-key')
    assert.equal(current.auth, 'auth-key')
  }, { existing: true })
})

test('web push subscribe is skipped without permission or a VAPID key', async () => {
  await withBrowserGlobals(async () => {
    globalThis.Notification.permission = 'denied'
    globalThis.Notification.requestPermission = async () => 'denied'
    const denied = (await pushPlugin.client.context({}))({ capabilities: { get: async () => ({ push_vapid_public_key: 'key' }) } })
    assert.equal(await denied.subscribe(), null)

    globalThis.Notification.permission = 'granted'
    globalThis.Notification.requestPermission = async () => 'granted'
    const noKey = (await pushPlugin.client.context({}))({ capabilities: { get: async () => ({}) } })
    assert.equal(await noKey.subscribe(), null)
  })
})

test('web push unsubscribe revokes the server row and the browser subscription', async () => {
  await withBrowserGlobals(async ({ isUnsubscribed }) => {
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-1', endpoint: 'https://push.example/abc' }]
      }), { status: 200 }),
      new Response(null, { status: 204 })
    ])
    try {
      const api = (await pushPlugin.client.context({}))({ auth: { getToken: () => 'token-1' } })
      assert.equal(await api.unsubscribe(), true)
      assert.equal(calls[0].url, '/api/v1/users/me/push-subscriptions')
      assert.equal(calls[1].url, '/api/v1/users/me/push-subscriptions/sub-1')
      assert.equal(calls[1].options.method, 'DELETE')
      assert.equal(isUnsubscribed(), true)
    } finally {
      restore()
    }
  }, { existing: true })
})

test('web push notifications reach the app until the subscription aborts', async () => {
  await withBrowserGlobals(async ({ listeners }) => {
    const api = (await pushPlugin.client.context({}))({})
    const seen = []
    const controller = new AbortController()
    api.onNotification((payload) => seen.push(payload), controller.signal)

    listeners.get('message')({ data: { type: 'push-notification', payload: { title: 'Hi' } } })
    listeners.get('message')({ data: { type: 'other' } })
    controller.abort()

    assert.deepEqual(seen, [{ title: 'Hi' }])
    assert.equal(listeners.has('message'), false)
  })
})

test('the mark-read notification action forwards the room to chat', async () => {
  const marked = []
  await withBrowserGlobals(async ({ listeners }) => {
    (await pushPlugin.client.context({}))({
      chat: { markRoomRead: async (roomId) => { marked.push(roomId) } }
    })

    listeners.get('message')({ data: { type: 'MARK_ROOM_READ', roomId: 'r1' } })
    listeners.get('message')({ data: { type: 'other' } })
    listeners.get('message')({ data: { type: 'MARK_ROOM_READ', roomId: '' } })
    await new Promise((resolve) => setImmediate(resolve))

    assert.deepEqual(marked, ['r1'])
  })
})
