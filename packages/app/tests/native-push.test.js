import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  NATIVE_NOTIFICATION_CHANNEL,
  clearNativePushState,
  ensureNativeNotificationChannel,
  nativePushPermission,
  nativePushTarget,
  nativeSubscriptionBody,
  onNativePushEvent,
  readNativePushState,
  requestNativeToken,
  writeNativePushState,
  unifiedPushRegistration,
  registerUnifiedPush,
  unregisterUnifiedPush,
  requestAndroidNotificationPermission,
  checkAndroidNotificationPermission
} from '../src/lib/push/native-push.js'

const memoryStorage = () => {
  const map = new Map()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  }
}

const fakePlugin = ({ receive = 'granted', token = 'tok-1', fail = false } = {}) => {
  const listeners = new Map()
  const removed = []
  return {
    removed,
    requestPermissions: async () => ({ receive }),
    register: async () => {
      queueMicrotask(() => {
        if (fail) listeners.get('registrationError')?.({ error: 'boom' })
        else listeners.get('registration')?.({ value: token })
      })
    },
    addListener: (name, callback) => {
      listeners.set(name, callback)
      return { remove: () => { removed.push(name) } }
    }
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('nativePushTarget resolves Android UnifiedPush and iOS APNs plugins', () => {
  assert.equal(nativePushTarget(null), null)
  assert.equal(nativePushTarget({ getPlatform: () => 'web', Plugins: {} }), null)
  assert.equal(nativePushTarget({ getPlatform: () => 'ios', Plugins: {} }), null)
  assert.equal(nativePushTarget({ getPlatform: () => 'android', Plugins: { PushNotifications: {} } }), null)
  const callUI = { unifiedPushStatus: async () => ({ available: true }) }
  assert.deepEqual(nativePushTarget({ getPlatform: () => 'android', Plugins: { CallUI: callUI } }), {
    platform: 'android',
    plugin: callUI,
    transport: 'unifiedpush'
  })
  const apns = {}
  assert.deepEqual(nativePushTarget({ getPlatform: () => 'ios', Plugins: { PushNotifications: apns } }), {
    platform: 'ios',
    plugin: apns,
    transport: 'apns'
  })
})

test('Android creates the messages notification channel on boot', async () => {
  const channels = []
  const plugin = { createChannel: async (channel) => { channels.push(channel) } }
  assert.equal(await ensureNativeNotificationChannel({ platform: 'android', plugin }), true)
  assert.deepEqual(channels, [NATIVE_NOTIFICATION_CHANNEL])
  assert.equal(NATIVE_NOTIFICATION_CHANNEL.id, 'messages_v2')
  assert.equal(NATIVE_NOTIFICATION_CHANNEL.sound, 'atoll_notification_message')
  assert.equal(await ensureNativeNotificationChannel({ platform: 'ios', plugin }), false)
  assert.equal(await ensureNativeNotificationChannel({ platform: 'android', plugin: {} }), false)
  assert.equal(await ensureNativeNotificationChannel({
    platform: 'android',
    plugin: { createChannel: async () => { throw new Error('unavailable') } }
  }), false)
})

test('the native push state round-trips through storage', () => {
  const storage = memoryStorage()
  assert.equal(readNativePushState(storage), null)
  writeNativePushState(storage, { token: 't', platform: 'android', subscriptionId: 's-1' })
  assert.deepEqual(readNativePushState(storage), { token: 't', platform: 'android', subscriptionId: 's-1' })
  clearNativePushState(storage)
  assert.equal(readNativePushState(storage), null)
})

test('the subscription body keeps the push token and device fields', () => {
  assert.deepEqual(
    nativeSubscriptionBody({ platform: 'ios', token: 't', deviceId: 'd', userAgent: 'ua' }),
    {
      platform: 'ios',
      push_token: 't',
      notification_preview_key: null,
      notification_previews_enabled: true,
      voip_token: null,
      device_id: 'd',
      user_agent: 'ua',
      browser_id: null
    }
  )
  assert.deepEqual(
    nativeSubscriptionBody({
      platform: 'ios',
      token: 't',
      notificationPreviewKey: 'pk',
      voipToken: 'vk',
      notificationPreviewsEnabled: false
    }),
    {
      platform: 'ios',
      push_token: 't',
      notification_preview_key: 'pk',
      notification_previews_enabled: false,
      voip_token: 'vk',
      device_id: null,
      user_agent: null,
      browser_id: null
    }
  )
})

test('unifiedpush subscription body carries endpoint and encryption keys', () => {
  assert.deepEqual(
    nativeSubscriptionBody({
      platform: 'unifiedpush',
      token: 'https://ntfy.example/up/abc',
      endpoint: 'https://ntfy.example/up/abc',
      p256dh: 'key-1',
      auth: 'auth-1',
      notificationPreviewKey: 'pk'
    }),
    {
      platform: 'unifiedpush',
      endpoint: 'https://ntfy.example/up/abc',
      p256dh: 'key-1',
      auth: 'auth-1',
      notification_preview_key: 'pk',
      notification_previews_enabled: true,
      device_id: null,
      user_agent: null,
      browser_id: null
    }
  )
})

test('UnifiedPush registration helpers use the native CallUI methods', async () => {
  const plugin = {
    unifiedPushRegistration: async () => ({
      endpoint: 'https://ntfy.example/up/abc',
      p256dh: 'key-1',
      auth: 'auth-1',
      distributor: 'io.heckel.ntfy'
    }),
    unifiedPushRegister: async ({ vapidKey }) => {
      assert.equal(vapidKey, 'vapid')
      return {
        endpoint: 'https://ntfy.example/up/new',
        p256dh: 'key-2',
        auth: 'auth-2',
        distributor: 'io.heckel.ntfy'
      }
    },
    unifiedPushUnregister: async () => { plugin.unregistered = true },
    requestNotificationPermission: async () => ({ granted: true }),
    checkNotificationPermission: async () => ({ granted: false })
  }
  assert.equal((await unifiedPushRegistration(plugin)).p256dh, 'key-1')
  assert.equal((await registerUnifiedPush(plugin, 'vapid')).endpoint, 'https://ntfy.example/up/new')
  await unregisterUnifiedPush(plugin)
  assert.equal(plugin.unregistered, true)
  assert.equal(await requestAndroidNotificationPermission(plugin), true)
  assert.equal(await checkAndroidNotificationPermission(plugin), 'default')
})

test('nativePushPermission maps plugin permission states without prompting', async () => {
  assert.equal(await nativePushPermission(null), null)
  assert.equal(await nativePushPermission({}), null)
  assert.equal(await nativePushPermission({
    checkPermissions: async () => ({ receive: 'granted' })
  }), 'granted')
  assert.equal(await nativePushPermission({
    checkPermissions: async () => ({ receive: 'denied' })
  }), 'denied')
  assert.equal(await nativePushPermission({
    checkPermissions: async () => ({ receive: 'prompt' })
  }), 'default')
  assert.equal(await nativePushPermission({
    checkPermissions: async () => ({ receive: 'prompt-with-rationale' })
  }), 'default')
  assert.equal(await nativePushPermission({
    checkPermissions: async () => { throw new Error('unavailable') }
  }), null)
})

test('requestNativeToken waits for the registration token', async () => {
  const plugin = fakePlugin()
  assert.equal(await requestNativeToken(plugin), 'tok-1')
  await tick()
  assert.deepEqual(plugin.removed.sort(), ['registration', 'registrationError'])
})

test('requestNativeToken returns null when permission is denied', async () => {
  const plugin = fakePlugin({ receive: 'denied' })
  assert.equal(await requestNativeToken(plugin), null)
})

test('requestNativeToken rejects registration errors', async () => {
  const plugin = fakePlugin({ fail: true })
  await assert.rejects(requestNativeToken(plugin), /boom/)
})

test('onNativePushEvent forwards events and removes its listener', async () => {
  const listeners = new Map()
  const removed = []
  const plugin = {
    addListener: (name, callback) => {
      listeners.set(name, callback)
      return { remove: () => { removed.push(name) } }
    }
  }
  const actions = []
  const unsubscribe = onNativePushEvent(plugin, 'pushNotificationActionPerformed', (action) => actions.push(action))
  await tick()
  listeners.get('pushNotificationActionPerformed')({ notification: { data: { roomId: 'r-1' } } })
  assert.deepEqual(actions, [{ notification: { data: { roomId: 'r-1' } } }])
  unsubscribe()
  await tick()
  assert.deepEqual(removed, ['pushNotificationActionPerformed'])
})
