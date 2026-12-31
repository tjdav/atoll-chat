/**
 * Native push transport (Capacitor PushNotifications).
 *
 * The web transport lives in the push plugin; this module holds the
 * platform-independent pieces so they can be unit tested: target detection,
 * the stored token state, the subscription body and the token handshake.
 */

export const NATIVE_PUSH_KEY = 'atoll_native_push'

/**
 * Resolves the native push target, if this runtime has one.
 *
 * @param {object} capacitor the Capacitor global
 * @returns {{ platform: 'ios' | 'android', plugin: object } | null}
 */
export function nativePushTarget(capacitor) {
  const platform = capacitor?.getPlatform?.()
  if (platform !== 'ios' && platform !== 'android') return null
  const plugin = capacitor?.Plugins?.PushNotifications
  return plugin ? { platform, plugin } : null
}

/**
 * The token and server row id remembered for this device.
 *
 * @param {Storage} storage
 * @returns {{ token: string, platform: string, subscriptionId: string | null } | null}
 */
export function readNativePushState(storage) {
  try {
    const raw = storage?.getItem?.(NATIVE_PUSH_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed?.token ? parsed : null
  } catch {
    return null
  }
}

/** @param {Storage} storage @param {{ token: string, platform: string, subscriptionId: string | null }} value */
export function writeNativePushState(storage, value) {
  try {
    storage?.setItem?.(NATIVE_PUSH_KEY, JSON.stringify(value))
  } catch {}
}

/** @param {Storage} storage */
export function clearNativePushState(storage) {
  try {
    storage?.removeItem?.(NATIVE_PUSH_KEY)
  } catch {}
}

/**
 * The subscription payload for POST /users/me/push-subscriptions.
 *
 * @param {{ platform: string, token: string, deviceId?: string | null, userAgent?: string | null, browserId?: string | null,
 *   notificationPreviewKey?: string | null, voipToken?: string | null, notificationPreviewsEnabled?: boolean }} options
 */
export function nativeSubscriptionBody({
  platform,
  token,
  deviceId = null,
  userAgent = null,
  browserId = null,
  notificationPreviewKey = null,
  voipToken = null,
  notificationPreviewsEnabled = true
}) {
  return {
    platform,
    push_token: token,
    notification_preview_key: notificationPreviewKey || null,
    notification_previews_enabled: notificationPreviewsEnabled !== false,
    voip_token: voipToken || null,
    device_id: deviceId,
    user_agent: userAgent,
    browser_id: browserId
  }
}

/**
 * Android 8+ notification channel shared with the server FCM payload.
 * The same id (`messages_v2`) is configured in AndroidManifest.xml as the
 * default channel and in server/src/push/fcm.rs. The version suffix lets an
 * upgraded build publish a new custom notification sound: Android channels
 * keep their original sound forever once created.
 */
export const NATIVE_NOTIFICATION_CHANNEL = Object.freeze({
  id: 'messages_v2',
  name: 'Messages',
  description: 'Chat message notifications',
  importance: 3,
  visibility: 1,
  vibration: true,
  lights: true,
  lightColor: '#297370',
  sound: 'atoll_notification_message'
})

/**
 * Creates the Android notification channel when the plugin supports it.
 *
 * @param {{ platform: string, plugin: object } | null} target
 * @returns {Promise<boolean>}
 */
export async function ensureNativeNotificationChannel(target) {
  if (target?.platform !== 'android') return false
  const createChannel = target.plugin?.createChannel
  if (typeof createChannel !== 'function') return false
  try {
    await createChannel.call(target.plugin, NATIVE_NOTIFICATION_CHANNEL)
    return true
  } catch {
    return false
  }
}

/**
 * Reads the current native notification permission without prompting.
 *
 * @param {object} plugin the Capacitor PushNotifications plugin
 * @returns {Promise<'granted' | 'denied' | 'default' | null>}
 */
export async function nativePushPermission(plugin) {
  if (typeof plugin?.checkPermissions !== 'function') return null
  try {
    const result = await plugin.checkPermissions()
    const receive = result?.receive
    if (receive === 'granted') return 'granted'
    if (receive === 'denied') return 'denied'
    if (receive === 'prompt' || receive === 'prompt-with-rationale') return 'default'
    return 'default'
  } catch {
    return null
  }
}

/**
 * Asks for permission, registers with the push service and resolves the
 * device token. Resolves null when the user denies permission.
 *
 * @param {object} plugin the Capacitor PushNotifications plugin
 * @param {{ timeoutMs?: number }} options
 * @returns {Promise<string | null>}
 */
export async function requestNativeToken(plugin, { timeoutMs = 15_000 } = {}) {
  const permission = await plugin.requestPermissions?.()
  if (permission && permission.receive !== 'granted') return null

  let registrationHandle = null
  let errorHandle = null
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('push_registration_timeout')), timeoutMs)
      registrationHandle = plugin.addListener('registration', (value) => {
        clearTimeout(timer)
        resolve(value?.value ?? null)
      })
      errorHandle = plugin.addListener('registrationError', (error) => {
        clearTimeout(timer)
        reject(new Error(error?.error ?? 'push_registration_failed'))
      })
      Promise.resolve(plugin.register()).catch((error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
  } finally {
    for (const handle of [registrationHandle, errorHandle]) {
      Promise.resolve(handle).then((resolved) => resolved?.remove?.()).catch(() => {})
    }
  }
}

/**
 * Forwards a native push event to the app.
 *
 * @param {object} plugin the Capacitor PushNotifications plugin
 * @param {string} eventName e.g. pushNotificationActionPerformed
 * @param {(event: object) => void} callback
 * @returns {() => void} unsubscribe
 */
export function onNativePushEvent(plugin, eventName, callback) {
  let handle = null
  Promise.resolve(plugin.addListener(eventName, (event) => callback(event)))
    .then((resolved) => { handle = resolved })
    .catch(() => {})
  return () => {
    Promise.resolve(handle).then((resolved) => resolved?.remove?.()).catch(() => {})
    handle = null
  }
}
