/**
 * Notification alert (V2-95): a short bundled sound and/or vibration.
 *
 * The platform APIs are injected so this is testable in Node, and every call
 * is best effort: browsers block audio before a user gesture and some devices
 * have no vibration motor.
 */

export const NOTIFICATION_ALERT_SOUNDS = Object.freeze({
  message: '/sounds/notification-message.wav',
  mention: '/sounds/notification-mention.wav',
  call: '/sounds/ringtone-default.wav'
})

export function notificationAlertSoundPath(category = 'message') {
  return NOTIFICATION_ALERT_SOUNDS[category] ?? NOTIFICATION_ALERT_SOUNDS.message
}

/**
 * @param {{ category?: string, soundEnabled?: boolean, vibrationEnabled?: boolean,
 *   Audio?: typeof Audio | null, vibrate?: ((pattern: number[]) => boolean) | null }} [options]
 * @returns {{ sound: boolean, vibration: boolean }}
 */
export function playNotificationAlert({
  category = 'message',
  soundEnabled = true,
  vibrationEnabled = true,
  Audio: AudioCtor = globalThis.Audio,
  vibrate = globalThis.navigator?.vibrate?.bind?.(globalThis.navigator) ?? null
} = {}) {
  const played = { sound: false, vibration: false }

  if (vibrationEnabled && typeof vibrate === 'function') {
    const pattern = category === 'call'
      ? [200, 80, 200]
      : category === 'mention' ? [80, 40, 80] : [40]
    try {
      played.vibration = vibrate(pattern) !== false
    } catch {}
  }

  if (soundEnabled && typeof AudioCtor === 'function') {
    try {
      const audio = new AudioCtor(notificationAlertSoundPath(category))
      audio.loop = false
      audio.preload = 'auto'
      const started = audio.play?.()
      if (started && typeof started.catch === 'function') started.catch(() => {})
      played.sound = true
    } catch {}
  }

  return played
}
