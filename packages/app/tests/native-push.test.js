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
  writeNativePushState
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

test('nativePushTarget only resolves on Capacitor ios/android with the plugin', () => {
  assert.equal(nativePushTarget(null), null)
  assert.equal(nativePushTarget({ getPlatform: () => 'web', Plugins: {} }), null)
  assert.equal(nativePushTarget({ getPlatform: () => 'ios', Plugins: {} }), null)
  const plugin = {}
  assert.deepEqual(nativePushTarget({ getPlatform: () => 'android', Plugins: { PushNotifications: plugin } }), {
    platform: 'android',
    plugin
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
