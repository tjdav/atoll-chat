/**
 * Notification alert (V2-95): a short tone and/or vibration.
 *
 * The platform APIs are injected so this is testable in Node, and every call
 * is best effort: browsers block audio before a user gesture and some devices
 * have no vibration motor.
 */

let sharedContext = null

const contextFor = (AudioContextCtor) => {
  if (!sharedContext) sharedContext = new AudioContextCtor()
  return sharedContext
}

/**
 * @param {{ category?: string, soundEnabled?: boolean, vibrationEnabled?: boolean,
 *   AudioContext?: typeof AudioContext | null, vibrate?: ((pattern: number[]) => boolean) | null }} [options]
 * @returns {{ sound: boolean, vibration: boolean }}
 */
export function playNotificationAlert({
  category = 'message',
  soundEnabled = true,
  vibrationEnabled = true,
  AudioContext: AudioContextCtor = globalThis.AudioContext,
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

  if (soundEnabled && typeof AudioContextCtor === 'function') {
    try {
      const context = contextFor(AudioContextCtor)
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.frequency.value = category === 'mention' ? 880 : 660
      gain.gain.value = 0.04
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start()
      oscillator.stop(context.currentTime + 0.12)
      played.sound = true
    } catch {}
  }

  return played
}
