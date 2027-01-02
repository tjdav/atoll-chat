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
  const registerCalls = []
  const updateCalls = []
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
    update: async () => { updateCalls.push(true) },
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
        register: async (url, options) => {
          registerCalls.push({ url: String(url), options })
          return registration
        },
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
    return await run({
      listeners,
      registerCalls,
      updateCalls,
      isUnsubscribed: () => unsubscribed
    })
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

test('startup updates the service worker, preview flag, and repairs local key records', async () => {
  await withBrowserGlobals(async ({ registerCalls, updateCalls }) => {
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
    const secure = new Map([['notification_preview_key:sub-old', 'not-valid-json']])
    const secureStorage = {
      get: async (key) => secure.get(key) ?? null,
      set: async (key, value) => { secure.set(key, value); return value },
      delete: async (key) => secure.delete(key),
      clear: async () => secure.clear()
    }
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-old', platform: 'web', browser_id: 'browser-test' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-old' }), { status: 201, headers: { 'content-type': 'application/json' } })
    ])
    let prefersPreviews = false
    try {
      ;(await pushPlugin.client.context(testContext({})))(testContext({
        secureStorage,
        preferences: {
          get: (key) => (key === 'app:notificationPreviews' ? prefersPreviews : null),
          ready: async () => {},
          subscribe: () => () => {}
        },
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
      assert.equal(body.notification_previews_enabled, false)
      assert.equal(typeof body.notification_preview_key, 'string')
      assert.ok(body.notification_preview_key.length > 40)

      assert.equal(registerCalls[0].url, '/sw.js')
      assert.deepEqual(registerCalls[0].options, { type: 'module', updateViaCache: 'none' })
      assert.ok(updateCalls.length >= 1, 'startup reconciliation refreshes the service worker')

      const repairedKey = JSON.parse(secure.get('notification_preview_key:sub-old'))
      assert.equal(repairedKey.publicKey, body.notification_preview_key)
      assert.equal(repairedKey.privateJwk.crv, 'P-256')
      const meta = JSON.parse(secure.get('notification_preview_meta:sub-old'))
      assert.equal(meta.enabled, false)
      assert.equal(secure.get('notification_preview_account:user-1'), 'sub-old')
      assert.equal(prefersPreviews, false)
    } finally {
      restore()
      if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
      else delete globalThis.localStorage
    }
  }, { existing: true })
})

test('foreground and online reconciliation is throttled', async () => {
  await withBrowserGlobals(async () => {
    const listeners = []
    const originalAddEventListener = globalThis.addEventListener
    globalThis.addEventListener = (type, callback) => {
      if (type === 'online') listeners.push(callback)
    }
    let foregroundCallback = null
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-old', platform: 'web', browser_id: 'browser-test' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-old' }), { status: 201, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-old', platform: 'web', browser_id: 'browser-test' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-old' }), { status: 201, headers: { 'content-type': 'application/json' } })
    ])
    try {
      ;(await pushPlugin.client.context(testContext({})))(testContext({
        lifecycle: {
          onForeground: (callback) => {
            foregroundCallback = callback
            return () => {}
          }
        },
        auth: {
          getToken: () => 'token-1',
          session: () => ({ user_id: 'user-1' })
        }
      }))
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(calls.length, 2, 'startup reconciles once')
      assert.equal(typeof foregroundCallback, 'function')
      assert.equal(listeners.length, 1)
      foregroundCallback()
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(calls.length, 4, 'foreground reconciles once')
      foregroundCallback()
      listeners[0]()
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(calls.length, 4, 'repeated resume/online events are throttled')
    } finally {
      restore()
      if (originalAddEventListener === undefined) delete globalThis.addEventListener
      else globalThis.addEventListener = originalAddEventListener
    }
  }, { existing: true })
})

test('turning previews off updates local metadata without deleting keys', async () => {
  await withBrowserGlobals(async () => {
    const secure = new Map()
    const secureStorage = {
      get: async (key) => secure.get(key) ?? null,
      set: async (key, value) => { secure.set(key, value); return value },
      delete: async (key) => secure.delete(key),
      clear: async () => secure.clear()
    }
    let preferenceCallback = null
    let prefersPreviews = true
    const { calls, restore } = stubFetch([
      new Response(JSON.stringify({
        subscriptions: [{ id: 'sub-old', platform: 'web', browser_id: 'browser-test' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ id: 'sub-old' }), { status: 201, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ notification_previews_enabled: false }), { status: 200 })
    ])
    try {
      ;(await pushPlugin.client.context(testContext({})))(testContext({
        secureStorage,
        preferences: {
          get: (key) => (key === 'app:notificationPreviews' ? prefersPreviews : null),
          ready: async () => {},
          subscribe: (_key, callback) => {
            preferenceCallback = callback
            return () => {}
          }
        },
        auth: {
          getToken: () => 'token-1',
          session: () => ({ user_id: 'user-1' })
        }
      }))
      await new Promise((resolve) => setTimeout(resolve, 60))
      const originalKey = secure.get('notification_preview_key:sub-old')
      assert.ok(originalKey)
      prefersPreviews = false
      preferenceCallback(false)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(secure.get('notification_preview_key:sub-old'), originalKey)
      assert.equal(JSON.parse(secure.get('notification_preview_meta:sub-old')).enabled, false)
      assert.equal(calls.at(-1).url, '/api/v1/users/me/notification-previews')
    } finally {
      restore()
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
  capability = {
    push_enabled: true,
    push_providers: {
      unifiedpush: true,
      unifiedpush_server_url: 'https://ntfy.example',
      android: false
    }
  },
  pluginOverrides = {},
  disable = false,
  registration = null
} = {}) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const storage = new Map()
  if (disable) storage.set('atoll_push_disabled', '1')
  const calls = { permission: 0, register: 0, unregister: 0, refresh: 0 }
  const listeners = new Map()
  let currentRegistration = registration
  const plugin = {
    configure: async () => {},
    getPreviewKey: async () => ({ publicKey: 'preview-key' }),
    pushAvailable: async () => ({ available: true }),
    unifiedPushStatus: async () => ({
      available: true,
      distributor: 'io.heckel.ntfy',
      distributors: ['io.heckel.ntfy']
    }),
    unifiedPushRegistration: async () => currentRegistration,
    unifiedPushRegister: async () => {
      calls.register += 1
      currentRegistration = {
        endpoint: 'https://ntfy.example/up/token-1',
        p256dh: 'p256dh-1',
        auth: 'auth-1',
        distributor: 'io.heckel.ntfy'
      }
      return currentRegistration
    },
    unifiedPushUnregister: async () => {
      calls.unregister += 1
      currentRegistration = null
    },
    pickUnifiedPushDistributor: async () => ({ selected: true }),
    checkNotificationPermission: async () => ({ granted: calls.permission > 0 }),
    requestNotificationPermission: async () => {
      calls.permission += 1
      return { granted: true }
    },
    addListener: (name, callback) => {
      listeners.set(name, callback)
      return { remove: () => listeners.delete(name) }
    },
    ...pluginOverrides
  }
  globalThis.window = {
    Capacitor: { getPlatform: () => 'android', Plugins: { CallUI: plugin } }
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
    return await run({
      calls,
      storage,
      fetchCalls,
      listeners,
      plugin,
      setRegistration: (next) => { currentRegistration = next }
    })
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
      capabilities: { get: async () => ({
        push_enabled: true,
        push_providers: { unifiedpush: true, unifiedpush_server_url: 'https://ntfy.example', android: false }
      }) }
    }))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.permission, 0)
    assert.equal(fetchCalls.length, 0)
    assert.equal(storage.get('atoll_push_disabled'), '1')
    assert.equal((await api.status()).optOut, true)
    assert.equal((await api.status()).serverUrl, 'https://ntfy.example')

    const result = await api.subscribe()
    assert.equal(result.id, 'sub-native-1')
    assert.equal(storage.has('atoll_push_disabled'), false)
    assert.equal(calls.permission, 1)
    assert.equal(calls.register, 1)
    assert.equal(fetchCalls[0].url, '/api/v1/users/me/push-subscriptions')
    const body = JSON.parse(fetchCalls[0].options.body)
    assert.equal(body.platform, 'unifiedpush')
    assert.equal(body.endpoint, 'https://ntfy.example/up/token-1')
    assert.equal(body.p256dh, 'p256dh-1')
    assert.equal(body.auth, 'auth-1')
    assert.equal((await api.status()).kind, 'enabled')

    assert.equal(await api.unsubscribe(), true)
    assert.equal(calls.unregister, 1)
    assert.equal(storage.get('atoll_push_disabled'), '1')
    assert.equal(fetchCalls.at(-1).options.method, 'DELETE')
    assert.equal((await api.status()).kind, 'disabled')
  }, { disable: true })
})

test('native push reports missing distributor and disabled server providers', async () => {
  await withNativePushGlobals(async ({ calls, fetchCalls }) => {
    const api = (await pushPlugin.client.context(testContext({})))(testContext({
      auth: { getToken: () => null },
      capabilities: { get: async () => ({
        push_enabled: true,
        push_providers: { unifiedpush: true, unifiedpush_server_url: 'https://ntfy.example' }
      }) }
    }))
    const status = await api.status()
    assert.equal(status.kind, 'unavailable')
    assert.equal(status.providerReason, 'no-distributor')
    assert.equal(status.serverUrl, 'https://ntfy.example')
    assert.equal(await api.subscribe(), null)
    assert.equal(calls.register, 0)
    assert.equal(fetchCalls.length, 0)

    const providerOff = (await pushPlugin.client.context(testContext({})))(testContext({
      capabilities: { get: async () => ({
        push_enabled: true,
        push_providers: { unifiedpush: false, unifiedpush_server_url: 'https://ntfy.example' }
      }) }
    }))
    const offStatus = await providerOff.status()
    assert.equal(offStatus.kind, 'unavailable')
    assert.equal(offStatus.providerReason, 'provider-unavailable')
  }, {
    pluginOverrides: {
      pushAvailable: async () => ({ available: false }),
      unifiedPushStatus: async () => ({ available: false, distributor: null, distributors: [] }),
      unifiedPushRegistration: async () => null
    }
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


test('native startup reconciles an existing UnifiedPush subscription with the current preview key', async () => {
  await withNativePushGlobals(async ({ calls, storage, fetchCalls }) => {
    storage.set('atoll_native_push', JSON.stringify({
      token: 'https://ntfy.example/up/existing',
      platform: 'unifiedpush',
      subscriptionId: 'sub-old'
    }))
    let prefersPreviews = false
    ;(await pushPlugin.client.context(testContext({})))(testContext({
      preferences: {
        get: (key) => (key === 'app:notificationPreviews' ? prefersPreviews : null),
        ready: async () => {},
        subscribe: () => () => {}
      },
      auth: { getToken: () => 'token-1' }
    }))
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(calls.register, 0, 'existing registration is reused instead of registering again')
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, '/api/v1/users/me/push-subscriptions')
    const body = JSON.parse(fetchCalls[0].options.body)
    assert.equal(body.platform, 'unifiedpush')
    assert.equal(body.endpoint, 'https://ntfy.example/up/existing')
    assert.equal(body.p256dh, 'p256dh-existing')
    assert.equal(body.auth, 'auth-existing')
    assert.equal(body.notification_preview_key, 'preview-key')
    assert.equal(body.notification_previews_enabled, false)
    assert.equal(JSON.parse(storage.get('atoll_native_push')).subscriptionId, 'sub-native-1')
  }, {
    registration: {
      endpoint: 'https://ntfy.example/up/existing',
      p256dh: 'p256dh-existing',
      auth: 'auth-existing',
      distributor: 'io.heckel.ntfy'
    }
  })
})


test('UnifiedPush endpoint rotation revokes the old row and re-registers the new endpoint', async () => {
  await withNativePushGlobals(async ({ storage, fetchCalls, listeners, setRegistration }) => {
    storage.set('atoll_native_push', JSON.stringify({
      token: 'https://ntfy.example/up/old',
      platform: 'unifiedpush',
      subscriptionId: 'sub-old'
    }))
    ;(await pushPlugin.client.context(testContext({})))(testContext({
      preferences: {
        get: () => true,
        ready: async () => {},
        subscribe: () => () => {}
      },
      auth: { getToken: () => 'token-1' }
    }))
    await new Promise((resolve) => setTimeout(resolve, 40))
    fetchCalls.length = 0
    setRegistration({
      endpoint: 'https://ntfy.example/up/new',
      p256dh: 'p256dh-new',
      auth: 'auth-new',
      distributor: 'io.heckel.ntfy'
    })
    const endpointListener = listeners.get('unifiedPushEndpoint')
    assert.equal(typeof endpointListener, 'function')
    endpointListener({ endpoint: 'https://ntfy.example/up/new' })
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(fetchCalls[0].url, '/api/v1/users/me/push-subscriptions/sub-native-1')
    assert.equal(fetchCalls[0].options.method, 'DELETE')
    assert.equal(fetchCalls[1].url, '/api/v1/users/me/push-subscriptions')
    assert.equal(fetchCalls[1].options.method, 'POST')
    const body = JSON.parse(fetchCalls[1].options.body)
    assert.equal(body.platform, 'unifiedpush')
    assert.equal(body.endpoint, 'https://ntfy.example/up/new')
    assert.equal(body.p256dh, 'p256dh-new')
    assert.equal(body.auth, 'auth-new')
    assert.equal(body.notification_preview_key, 'preview-key')
    assert.equal(JSON.parse(storage.get('atoll_native_push')).token, 'https://ntfy.example/up/new')
    assert.equal(JSON.parse(storage.get('atoll_native_push')).subscriptionId, 'sub-native-1')
  }, {
    registration: {
      endpoint: 'https://ntfy.example/up/old',
      p256dh: 'p256dh-old',
      auth: 'auth-old',
      distributor: 'io.heckel.ntfy'
    }
  })
})
