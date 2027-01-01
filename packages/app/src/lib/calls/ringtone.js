/**
 * Incoming-call ringtone catalogue and platform-aware resolution.
 *
 * Built-in tones are canonical WAV loops shared by web and the native bridges
 * (the native copies are generated from packages/app/public/sounds by
 * sync-sound-assets.mjs). Android additionally offers the device's own
 * system-default ringtone.
 */

export const RINGTONE_SYSTEM = 'system'
export const RINGTONE_DEFAULT = 'default'
export const RINGBACK_ASSET_PATH = '/sounds/ringtone-ringback.wav'

export const BUILTIN_RINGTONE_SOUNDS = Object.freeze([
  RINGTONE_DEFAULT
])

export const RINGTONE_SOUNDS = Object.freeze([
  RINGTONE_SYSTEM,
  ...BUILTIN_RINGTONE_SOUNDS
])

const LABEL_KEYS = Object.freeze({
  [RINGTONE_SYSTEM]: 'settings.ringtoneSystemDefault',
  [RINGTONE_DEFAULT]: 'settings.ringtoneDefault'
})

/** Detects the native platform for ringtone capabilities (not layout). */
export function detectCallPlatform(runtime = globalThis) {
  const capacitor = runtime?.Capacitor
  if (typeof capacitor?.getPlatform === 'function') {
    const platform = capacitor.getPlatform()
    if (platform === 'android' || platform === 'ios') return platform
  }
  return 'web'
}

export function platformSupportsSystemRingtone(platform = detectCallPlatform()) {
  return platform === 'android'
}

export function defaultRingtoneForPlatform() {
  return RINGTONE_DEFAULT
}

export function ringtoneOptionLabelKey(sound) {
  return LABEL_KEYS[sound] ?? LABEL_KEYS[RINGTONE_DEFAULT]
}

export function availableRingtoneSounds(platform = detectCallPlatform()) {
  return platformSupportsSystemRingtone(platform)
    ? [...RINGTONE_SOUNDS]
    : [...BUILTIN_RINGTONE_SOUNDS]
}

/**
 * Resolves a saved ringtone value to one this platform can play. Missing,
 * malformed, legacy or unsupported values fall back to the custom default.
 */
export function normalizeRingtoneSound(value, platform = detectCallPlatform()) {
  if (typeof value === 'string') {
    const clean = value.trim()
    if (clean === RINGTONE_SYSTEM) {
      return platformSupportsSystemRingtone(platform) ? RINGTONE_SYSTEM : RINGTONE_DEFAULT
    }
    if (BUILTIN_RINGTONE_SOUNDS.includes(clean)) return clean
  }
  return defaultRingtoneForPlatform(platform)
}

export function ringtoneAssetPath(sound) {
  const resolved = BUILTIN_RINGTONE_SOUNDS.includes(sound) ? sound : RINGTONE_DEFAULT
  return `/sounds/ringtone-${resolved}.wav`
}

export function fallbackRingtoneSound(sound) {
  return BUILTIN_RINGTONE_SOUNDS.includes(sound) ? sound : RINGTONE_DEFAULT
}

function playWebSound(src, { loop = true, AudioCtor = globalThis.Audio, signal = null } = {}) {
  if (signal?.aborted || typeof AudioCtor !== 'function') return null
  try {
    const audio = new AudioCtor(src)
    audio.loop = Boolean(loop)
    audio.preload = 'auto'
    const stopIfAborted = () => stopWebRingtone(audio)
    signal?.addEventListener?.('abort', stopIfAborted, { once: true })
    const started = audio.play?.()
    if (started && typeof started.catch === 'function') {
      started.catch(() => {
        if (signal?.aborted) stopWebRingtone(audio)
      })
    }
    if (signal?.aborted) {
      stopWebRingtone(audio)
      return null
    }
    return audio
  } catch {
    return null
  }
}

/**
 * Plays a bundled ringtone on the web fallback path.
 * Returns the media element so callers can stop or discard it.
 */
export function playWebRingtone({ sound = RINGTONE_DEFAULT, ...options } = {}) {
  return playWebSound(ringtoneAssetPath(fallbackRingtoneSound(sound)), options)
}

/**
 * Plays the outgoing ringback tone on the web fallback path.
 * Returns the media element so callers can stop or discard it.
 */
export function playWebRingback(options = {}) {
  return playWebSound(RINGBACK_ASSET_PATH, options)
}

export function stopWebRingtone(audio) {
  if (!audio) return
  try { audio.pause?.() } catch {}
  try { audio.currentTime = 0 } catch {}
  try { audio.removeAttribute?.('src') } catch {}
  try { audio.load?.() } catch {}
}
