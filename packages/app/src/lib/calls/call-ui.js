/**
 * Native incoming-call UI bridge (CallUI Capacitor plugin).
 * Returns null on web/unsupported runtimes so callers can degrade cleanly.
 */
export function nativeCallUI() {
  return globalThis.window?.Capacitor?.Plugins?.CallUI ??
    globalThis.Capacitor?.Plugins?.CallUI ?? null
}

export function callUISupported() {
  const plugin = nativeCallUI()
  return Boolean(plugin?.showIncomingCall || plugin?.getPreviewKey)
}

export async function nativePushAvailable() {
  const plugin = nativeCallUI()
  if (!plugin?.pushAvailable) return true
  try {
    const result = await plugin.pushAvailable()
    return result?.available !== false
  } catch {
    return false
  }
}

export async function pickUnifiedPushDistributor() {
  const plugin = nativeCallUI()
  if (!plugin?.pickUnifiedPushDistributor) return false
  try {
    const result = await plugin.pickUnifiedPushDistributor()
    return Boolean(result?.selected)
  } catch {
    return false
  }
}

export async function configureNativeCallUI(serverUrl) {
  const plugin = nativeCallUI()
  if (!plugin?.configure || !serverUrl) return false
  try {
    await plugin.configure({ serverUrl: String(serverUrl).replace(/\/+$/, '') })
    return true
  } catch {
    return false
  }
}

export async function ensureNotificationPreviewKey() {
  const plugin = nativeCallUI()
  if (!plugin?.getPreviewKey) return null
  try {
    const result = await plugin.getPreviewKey()
    return result?.publicKey ?? null
  } catch {
    return null
  }
}

export async function getVoipToken() {
  const plugin = nativeCallUI()
  if (!plugin?.getVoipToken) return null
  try {
    return (await plugin.getVoipToken())?.token ?? null
  } catch {
    return null
  }
}

export async function showNativeIncomingCall(payload) {
  const plugin = nativeCallUI()
  if (!plugin?.showIncomingCall) return false
  try {
    await plugin.showIncomingCall(payload ?? {})
    return true
  } catch {
    return false
  }
}

export async function dismissNativeIncomingCall(callId) {
  const plugin = nativeCallUI()
  if (!plugin?.dismissIncomingCall) return false
  try {
    await plugin.dismissIncomingCall({ callId: callId ?? '' })
    return true
  } catch {
    return false
  }
}

export async function startNativeIncomingRingtone({ sound = '', preview = false } = {}) {
  const plugin = nativeCallUI()
  if (!plugin?.startIncomingRingtone) return false
  try {
    const result = await plugin.startIncomingRingtone({ sound: String(sound ?? ''), preview: Boolean(preview) })
    return result?.handled !== false
  } catch {
    return false
  }
}

export async function stopNativeIncomingRingtone() {
  const plugin = nativeCallUI()
  if (!plugin?.stopIncomingRingtone) return false
  try {
    await plugin.stopIncomingRingtone()
    return true
  } catch {
    return false
  }
}

export async function startNativeOutgoingRingtone() {
  const plugin = nativeCallUI()
  if (!plugin?.startOutgoingRingtone) return false
  try {
    const result = await plugin.startOutgoingRingtone()
    return result?.handled !== false
  } catch {
    return false
  }
}

export async function stopNativeOutgoingRingtone() {
  const plugin = nativeCallUI()
  if (!plugin?.stopOutgoingRingtone) return false
  try {
    await plugin.stopOutgoingRingtone()
    return true
  } catch {
    return false
  }
}

export async function setNativeCallPreferences(preferences = {}) {
  const plugin = nativeCallUI()
  if (!plugin?.setAlertPreferences) return false
  try {
    await plugin.setAlertPreferences({
      ringtone: preferences.ringtone !== false,
      sound: preferences.sound !== false,
      vibration: preferences.vibration !== false,
      previews: preferences.previews !== false,
      language: preferences.language ?? null,
      ringtoneSound: preferences.ringtoneSound ?? null
    })
    return true
  } catch {
    return false
  }
}

export async function consumeNativeCallAction() {
  const plugin = nativeCallUI()
  if (!plugin?.consumePendingAction) return null
  try {
    const result = await plugin.consumePendingAction()
    return result?.action ? result : null
  } catch {
    return null
  }
}

export async function consumeNativeCallDismissals() {
  const plugin = nativeCallUI()
  if (!plugin?.consumePendingCallDismissals) return []
  try {
    const result = await plugin.consumePendingCallDismissals()
    return Array.isArray(result?.actions) ? result.actions : []
  } catch {
    return []
  }
}

export function onNativeCallAction(callback, signal) {
  const plugin = nativeCallUI()
  if (!plugin?.addListener) return () => {}
  const handle = plugin.addListener('callAction', (event) => {
    if (event?.action || event?.type === 'call.answered' || event?.type === 'call.cancel') callback(event)
  })
  const abort = () => { Promise.resolve(handle).then((h) => h?.remove?.()).catch(() => {}) }
  signal?.addEventListener?.('abort', abort, { once: true })
  return abort
}

export function onNativeVoipToken(callback, signal) {
  const plugin = nativeCallUI()
  if (!plugin?.addListener) return () => {}
  const handle = plugin.addListener('voipToken', (event) => {
    if (event?.token) callback(String(event.token))
  })
  const abort = () => { Promise.resolve(handle).then((h) => h?.remove?.()).catch(() => {}) }
  signal?.addEventListener?.('abort', abort, { once: true })
  return abort
}

export async function resetNotificationPreviewKey() {
  const plugin = nativeCallUI()
  if (!plugin?.resetPreviewKey) return false
  try {
    await plugin.resetPreviewKey()
    return true
  } catch {
    return false
  }
}
