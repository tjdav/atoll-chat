import { testContext } from './helpers/context.js'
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
      new Response(JSON.stringify({ subscriptions: [] }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-1' }), { status: 201, headers: { 'content-type': 'application/json' } })
    ])
    try {
      const api = (await pushPlugin.client.context(testContext({})))(testContext({
        auth: { getToken: () => 'token-1' },
        capabilities: { get: async () => ({ push_vapid_public_key: encode(vapidKey) }) }
      }))

      assert.equal(api.supported(), true)
      assert.equal(api.permission(), 'granted')
      const result = await api.subscribe()
      assert.equal(result.id, 'sub-1')
      assert.deepEqual(globalThis.__pushOptions.applicationServerKey, vapidKey)
      assert.equal(globalThis.__pushOptions.userVisibleOnly, true)

      assert.equal(calls[0].url, '/api/v1/users/me/push-subscriptions')
      assert.equal(calls[0].options.headers.authorization, 'Bearer token-1')
      assert.equal(calls[1].url, '/api/v1/users/me/push-subscriptions')
      assert.equal(calls[1].options.method, 'POST')
      const body = JSON.parse(calls[1].options.body)
      assert.equal(body.platform, 'web')
      assert.equal(body.endpoint, 'https://push.example/abc')
      assert.equal(body.p256dh, 'p256dh-key')
      assert.equal(body.auth, 'auth-key')
      assert.equal(typeof body.notification_preview_key, 'string')
      assert.ok(body.notification_preview_key.length > 40)
      assert.equal(body.notification_previews_enabled, true)
    } finally {
      restore()
    }
  })
})

test('startup reconciles an existing web subscription key without changing its legacy preview flag', async () => {
  await withBrowserGlobals(async () => {
    const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const values = new Map([['atoll_browser_id', 'browser-test']])
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => { values.set(key, String(value)) },
        removeItem: (key) => { values.delete(key) }
      }
    })
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-old', platform: 'web', browser_id: 'browser-test' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-old' }), { status: 201, headers: { 'content-type': 'application/json' } })
    ])
    try {
      ;(await pushPlugin.client.context(testContext({})))(testContext({
        auth: {
          getToken: () => 'token-1',
          session: () => ({ user_id: 'user-1' })
        }
      }))
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(calls.length, 2)
      assert.equal(calls[0].url, '/api/v1/users/me/push-subscriptions')
      assert.equal(calls[0].options.headers.authorization, 'Bearer token-1')
      assert.equal(calls[1].options.method, 'POST')
      const body = JSON.parse(calls[1].options.body)
      assert.equal(body.browser_id, 'browser-test')
      assert.equal(typeof body.notification_preview_key, 'string')
      assert.equal(Object.hasOwn(body, 'notification_previews_enabled'), false)
    } finally {
      restore()
      if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
      else delete globalThis.localStorage
    }
  }, { existing: true })
})

test('changing notification previews syncs the account-level switch', async () => {
  await withBrowserGlobals(async () => {
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({ notification_previews_enabled: false }), { status: 200 })
    ])
    let preferenceCallback = null
    try {
      ;(await pushPlugin.client.context(testContext({})))(testContext({
        auth: {
          getToken: () => 'token-1',
          session: () => ({ user_id: 'user-1' })
        },
        preferences: {
          get: () => true,
          ready: async () => {},
          subscribe: (_key, callback) => {
            preferenceCallback = callback
            return () => {}
          }
        }
      }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(typeof preferenceCallback, 'function')
      preferenceCallback(false)
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(calls.length, 1)
      assert.equal(calls[0].url, '/api/v1/users/me/notification-previews')
      assert.equal(calls[0].options.method, 'PATCH')
      assert.equal(calls[0].options.headers.authorization, 'Bearer token-1')
      assert.deepEqual(JSON.parse(calls[0].options.body), { enabled: false })
    } finally {
      restore()
    }
  })
})

test('web push reports the current subscription state', async () => {
  await withBrowserGlobals(async () => {
    const api = (await pushPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(await api.subscription(), null)
  })
  await withBrowserGlobals(async () => {
    const api = (await pushPlugin.client.context(testContext({})))(testContext({}))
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
    const denied = (await pushPlugin.client.context(testContext({})))(testContext({ capabilities: { get: async () => ({ push_vapid_public_key: 'key' }) } }))
    assert.equal(await denied.subscribe(), null)

    globalThis.Notification.permission = 'granted'
    globalThis.Notification.requestPermission = async () => 'granted'
    const noKey = (await pushPlugin.client.context(testContext({})))(testContext({ capabilities: { get: async () => ({}) } }))
    assert.equal(await noKey.subscribe(), null)
  })
})

test('push status reflects server and provider availability', async () => {
  await withBrowserGlobals(async () => {
    const vapidKey = encode(crypto.getRandomValues(new Uint8Array(65)))
    const api = (await pushPlugin.client.context(testContext({})))(testContext({
      capabilities: {
        get: async () => ({
          push_enabled: true,
          push_vapid_public_key: vapidKey,
          push_providers: { web: true, desktop: true, ios: false, android: false }
        })
      }
    }))
    const status = await api.status()
    assert.equal(status.kind, 'disabled')
    assert.equal(status.providerAvailable, true)
    assert.equal(status.permission, 'granted')
    assert.equal(status.subscribed, false)

    const disabled = (await pushPlugin.client.context(testContext({})))(testContext({
      capabilities: {
        get: async () => ({
          push_enabled: true,
          push_vapid_public_key: vapidKey,
          push_providers: { web: false, desktop: false, ios: false, android: false }
        })
      }
    }))
    assert.equal((await disabled.status()).kind, 'unavailable')
    assert.equal((await disabled.status()).providerReason, 'provider-unavailable')
    assert.equal(await disabled.subscribe(), null)
    assert.equal((await disabled.status()).error, 'provider-unavailable')

    const serverOff = (await pushPlugin.client.context(testContext({})))(testContext({
      capabilities: {
        get: async () => ({
          push_enabled: false,
          push_providers: { web: false, desktop: false, ios: false, android: false }
        })
      }
    }))
    assert.equal((await serverOff.status()).kind, 'unavailable')
    assert.equal((await serverOff.status()).providerReason, 'server-disabled')
    assert.equal(await serverOff.subscribe(), null)
  })
})

const withNativePushGlobals = async (run, {
  capability = { push_enabled: true, push_providers: { android: true } },
  pluginOverrides = {},
  disable = false
} = {}) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const storage = new Map()
  if (disable) storage.set('atoll_push_disabled', '1')
  const calls = { permission: 0, register: 0, unregister: 0, refresh: 0 }
  const listeners = new Map()
  const plugin = {
    checkPermissions: async () => ({ receive: calls.permission === 0 ? 'prompt' : 'granted' }),
    requestPermissions: async () => {
      calls.permission += 1
      return { receive: 'granted' }
    },
    register: async () => {
      calls.register += 1
      queueMicrotask(() => listeners.get('registration')?.({ value: 'fcm-token-1' }))
    },
    unregister: async () => { calls.unregister += 1 },
    refresh: async () => { calls.refresh += 1 },
    createChannel: async () => true,
    addListener: (name, callback) => {
      listeners.set(name, callback)
      return { remove: () => listeners.delete(name) }
    },
    ...pluginOverrides
  }
  globalThis.window = {
    Capacitor: { getPlatform: () => 'android', Plugins: { PushNotifications: plugin } }
  }
  globalThis.localStorage = {
    getItem: (key) => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  }
  const originalFetch = globalThis.fetch
  const fetchCalls = []
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options })
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    return new Response(JSON.stringify({ id: 'sub-native-1' }), {
      status: 201,
      headers: { 'content-type': 'application/json' }
    })
  }
  try {
    return await run({ calls, storage, fetchCalls })
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor)
    else delete globalThis.window
    delete globalThis.localStorage
    globalThis.fetch = originalFetch
  }
}

test('native push opt-out prevents automatic registration and disable persists it', async () => {
  await withNativePushGlobals(async ({ calls, storage, fetchCalls }) => {
    const api = (await pushPlugin.client.context(testContext({})))(testContext({
      auth: { getToken: () => 'token-1' },
      capabilities: { get: async () => ({ push_enabled: true, push_providers: { android: true } }) }
    }))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.permission, 0)
    assert.equal(fetchCalls.length, 0)
    assert.equal(storage.get('atoll_push_disabled'), '1')
    assert.equal((await api.status()).optOut, true)

    const result = await api.subscribe()
    assert.equal(result.id, 'sub-native-1')
    assert.equal(storage.has('atoll_push_disabled'), false)
    assert.equal(calls.permission, 1)
    assert.equal(calls.register, 1)
    assert.equal(fetchCalls[0].url, '/api/v1/users/me/push-subscriptions')
    assert.equal(JSON.parse(fetchCalls[0].options.body).push_token, 'fcm-token-1')
    assert.equal((await api.status()).kind, 'enabled')

    assert.equal(await api.unsubscribe(), true)
    assert.equal(calls.unregister, 1)
    assert.equal(storage.get('atoll_push_disabled'), '1')
    assert.equal(fetchCalls.at(-1).options.method, 'DELETE')
    assert.equal((await api.status()).kind, 'disabled')
  }, { disable: true })
})

test('native push reports missing build config and disabled server providers', async () => {
  await withNativePushGlobals(async ({ calls, fetchCalls }) => {
    // Missing Firebase configuration makes CallUI.pushAvailable() false.
    globalThis.window.Capacitor.Plugins.CallUI = { pushAvailable: async () => ({ available: false }) }
    const api = (await pushPlugin.client.context(testContext({})))(testContext({
      auth: { getToken: () => null },
      capabilities: { get: async () => ({ push_enabled: true, push_providers: { android: true } }) }
    }))
    const status = await api.status()
    assert.equal(status.kind, 'unavailable')
    assert.equal(status.providerReason, 'native-unavailable')
    assert.equal(await api.subscribe(), null)
    assert.equal(calls.register, 0)
    assert.equal(fetchCalls.length, 0)

    delete globalThis.window.Capacitor.Plugins.CallUI
    const providerOff = (await pushPlugin.client.context(testContext({})))(testContext({
      capabilities: { get: async () => ({ push_enabled: true, push_providers: { android: false } }) }
    }))
    const offStatus = await providerOff.status()
    assert.equal(offStatus.kind, 'unavailable')
    assert.equal(offStatus.providerReason, 'provider-unavailable')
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
      const api = (await pushPlugin.client.context(testContext({})))(testContext({ auth: { getToken: () => 'token-1' } }))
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
    const api = (await pushPlugin.client.context(testContext({})))(testContext({}))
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
    (await pushPlugin.client.context(testContext({})))(testContext({
      chat: { markRoomRead: async (roomId) => { marked.push(roomId) } }
    }))

    listeners.get('message')({ data: { type: 'MARK_ROOM_READ', roomId: 'r1' } })
    listeners.get('message')({ data: { type: 'other' } })
    listeners.get('message')({ data: { type: 'MARK_ROOM_READ', roomId: '' } })
    await new Promise((resolve) => setImmediate(resolve))

    assert.deepEqual(marked, ['r1'])
  })
})
