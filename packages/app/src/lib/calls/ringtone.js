/**
 * Incoming-call ringtone catalogue and platform-aware resolution.
 *
 * Built-in tones are bundled M4A loops shared by web and the native bridges;
 * Android additionally offers the device's own system-default ringtone.
 */

export const RINGTONE_SYSTEM = 'system'
export const RINGTONE_ATOLL_CHIME = 'atoll-chime'
export const RINGTONE_SOFT_PULSE = 'soft-pulse'
export const RINGTONE_CLASSIC_BELL = 'classic-bell'

export const BUILTIN_RINGTONE_SOUNDS = Object.freeze([
  RINGTONE_ATOLL_CHIME,
  RINGTONE_SOFT_PULSE,
  RINGTONE_CLASSIC_BELL
])

export const RINGTONE_SOUNDS = Object.freeze([
  RINGTONE_SYSTEM,
  ...BUILTIN_RINGTONE_SOUNDS
])

const LABEL_KEYS = Object.freeze({
  [RINGTONE_SYSTEM]: 'settings.ringtoneSystemDefault',
  [RINGTONE_ATOLL_CHIME]: 'settings.ringtoneAtollChime',
  [RINGTONE_SOFT_PULSE]: 'settings.ringtoneSoftPulse',
  [RINGTONE_CLASSIC_BELL]: 'settings.ringtoneClassicBell'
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

export function defaultRingtoneForPlatform(platform = detectCallPlatform()) {
  return platform === 'android' ? RINGTONE_SYSTEM : RINGTONE_ATOLL_CHIME
}

export function ringtoneOptionLabelKey(sound) {
  return LABEL_KEYS[sound] ?? LABEL_KEYS[RINGTONE_ATOLL_CHIME]
}

export function availableRingtoneSounds(platform = detectCallPlatform()) {
  return platformSupportsSystemRingtone(platform)
    ? [...RINGTONE_SOUNDS]
    : [...BUILTIN_RINGTONE_SOUNDS]
}

/**
 * Resolves a saved ringtone value to one this platform can play. Missing,
 * malformed or unsupported values fall back to the platform default.
 */
export function normalizeRingtoneSound(value, platform = detectCallPlatform()) {
  if (typeof value === 'string') {
    const clean = value.trim()
    if (clean === RINGTONE_SYSTEM) {
      return platformSupportsSystemRingtone(platform) ? RINGTONE_SYSTEM : defaultRingtoneForPlatform(platform)
    }
    if (BUILTIN_RINGTONE_SOUNDS.includes(clean)) return clean
  }
  return defaultRingtoneForPlatform(platform)
}

export function ringtoneAssetPath(sound) {
  const resolved = BUILTIN_RINGTONE_SOUNDS.includes(sound) ? sound : RINGTONE_ATOLL_CHIME
  return `/sounds/ringtone-${resolved}.m4a`
}

export function fallbackRingtoneSound(sound) {
  return BUILTIN_RINGTONE_SOUNDS.includes(sound) ? sound : RINGTONE_ATOLL_CHIME
}

/**
 * Plays a bundled ringtone on the web fallback path.
 * Returns the media element so callers can stop or discard it.
 */
export function playWebRingtone(sound, { loop = true, AudioCtor = globalThis.Audio } = {}) {
  if (typeof AudioCtor !== 'function') return null
  try {
    const audio = new AudioCtor(ringtoneAssetPath(fallbackRingtoneSound(sound)))
    audio.loop = Boolean(loop)
    audio.preload = 'auto'
    const started = audio.play?.()
    if (started && typeof started.catch === 'function') started.catch(() => {})
    return audio
  } catch {
    return null
  }
}

export function stopWebRingtone(audio) {
  if (!audio) return
  try { audio.pause?.() } catch {}
  try { audio.currentTime = 0 } catch {}
  try { audio.removeAttribute?.('src') } catch {}
  try { audio.load?.() } catch {}
}
