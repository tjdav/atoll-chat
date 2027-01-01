/**
 * Allowlisted video output profiles and browser playback checks.
 *
 * Adaptive video renditions are produced on the sender's device through
 * Mediabunny. Only broadly supported container/codec combinations are
 * considered, in compatibility order, and receivers only select renditions
 * their runtime explicitly reports as playable.
 */

export const VIDEO_OUTPUT_PROFILES = Object.freeze([
  Object.freeze({
    id: 'mp4-h264-aac',
    container: 'mp4',
    mimeType: 'video/mp4',
    videoCodec: 'avc',
    audioCodec: 'aac',
    universal: true
  }),
  Object.freeze({
    id: 'webm-vp9-opus',
    container: 'webm',
    mimeType: 'video/webm',
    videoCodec: 'vp9',
    audioCodec: 'opus',
    universal: false
  }),
  Object.freeze({
    id: 'webm-vp8-opus',
    container: 'webm',
    mimeType: 'video/webm',
    videoCodec: 'vp8',
    audioCodec: 'opus',
    universal: false
  })
])

export const VIDEO_UNIVERSAL_PROFILE_ID = 'mp4-h264-aac'

const VIDEO_CODEC_CANDIDATES = Object.freeze({
  avc: Object.freeze(['avc1.42E01E', 'avc1.42001E', 'avc1.4D401E', 'avc1.64001F']),
  vp9: Object.freeze(['vp09.00.10.08', 'vp9']),
  vp8: Object.freeze(['vp8']),
  av1: Object.freeze(['av01.0.04M.08', 'av1']),
  hevc: Object.freeze(['hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0'])
})

const AUDIO_CODEC_CANDIDATES = Object.freeze({
  aac: Object.freeze(['mp4a.40.2']),
  opus: Object.freeze(['opus']),
  mp3: Object.freeze(['mp3']),
  vorbis: Object.freeze(['vorbis'])
})

const normalizeCodecName = (value) => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  return trimmed || null
}

/** Returns the allowlisted profile for an id, or null. */
export function videoOutputProfile (id) {
  return VIDEO_OUTPUT_PROFILES.find((profile) => profile.id === id) ?? null
}

/** True for the universal MP4/H.264/AAC profile. */
export function isUniversalVideoProfile (profile) {
  return profile?.id === VIDEO_UNIVERSAL_PROFILE_ID
}

/** True when the primary metadata represents a retained universal original. */
export function isRetainedOriginalVideo (item) {
  return Boolean(
    item &&
    item.videoCodec &&
    !['high', 'balanced', 'small'].includes(String(item.videoPreset ?? ''))
  )
}

/** Builds the MIME type strings to test with canPlayType / MediaSource. */
export function videoPlaybackMimeTypes (meta) {
  const mimeType = String(meta?.mimeType ?? meta?.type ?? '').trim()
  if (!mimeType) return []
  if (!mimeType.startsWith('video/')) return [mimeType]
  const videoCodec = normalizeCodecName(meta?.videoCodec)
  const audioCodec = normalizeCodecName(meta?.audioCodec)
  if (!videoCodec && !audioCodec) return [mimeType]
  const videoOptions = videoCodec
    ? (VIDEO_CODEC_CANDIDATES[videoCodec] ?? [videoCodec])
    : [null]
  const audioOptions = audioCodec
    ? (AUDIO_CODEC_CANDIDATES[audioCodec] ?? [audioCodec])
    : [null]
  const types = []
  for (const video of videoOptions) {
    for (const audio of audioOptions) {
      const codecs = [video, audio].filter(Boolean).join(', ')
      types.push(codecs ? `${mimeType}; codecs="${codecs}"` : mimeType)
    }
  }
  return [...new Set(types)]
}

/**
 * Creates a conservative runtime playback check backed by the current
 * browser's media element and MediaSource capabilities.
 *
 * When no capability API is available, only the primary is considered
 * potentially playable.
 */
export function createVideoPlaybackChecker (scope = globalThis) {
  let video = null
  try {
    video = typeof scope?.document?.createElement === 'function'
      ? scope.document.createElement('video')
      : null
  } catch {
    video = null
  }
  const canPlayType = video && typeof video.canPlayType === 'function'
    ? (type) => {
        try {
          return Boolean(video.canPlayType(type))
        } catch {
          return false
        }
      }
    : null
  const mediaSource = scope?.MediaSource
  const mseSupported = typeof mediaSource?.isTypeSupported === 'function'
    ? (type) => {
        try {
          return Boolean(mediaSource.isTypeSupported(type))
        } catch {
          return false
        }
      }
    : null
  const hasCapabilityProbe = Boolean(canPlayType || mseSupported)
  const cache = new Map()

  const supportsType = (type) => {
    if (!type) return false
    if (cache.has(type)) return cache.get(type)
    const supported = canPlayType
      ? canPlayType(type)
      : (mseSupported ? mseSupported(type) : false)
    cache.set(type, supported)
    return supported
  }

  return {
    available: hasCapabilityProbe,
    canPlay (meta, { primary = false } = {}) {
      if (!hasCapabilityProbe) return Boolean(primary)
      const mimeType = String(meta?.mimeType ?? meta?.type ?? '')
      if (!mimeType.startsWith('video/')) return true
      const types = videoPlaybackMimeTypes(meta)
      if (types.length === 0) return false
      return types.some((type) => supportsType(type))
    }
  }
}
