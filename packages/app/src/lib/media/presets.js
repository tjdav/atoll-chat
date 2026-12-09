/**
 * Transcode presets from client spec §9.1. Each preset scales image
 * dimensions, video resolution/bitrate and audio bitrate together.
 */
export const PRESETS = Object.freeze({
  high: Object.freeze({
    image: Object.freeze({ maxDimension: 2560, quality: 0.8 }),
    video: Object.freeze({ maxWidth: 1920, maxHeight: 1080, videoBitrate: 4_000_000, audioBitrate: 96_000 }),
    audio: Object.freeze({ bitrate: 96_000 })
  }),
  balanced: Object.freeze({
    image: Object.freeze({ maxDimension: 1920, quality: 0.7 }),
    video: Object.freeze({ maxWidth: 1280, maxHeight: 720, videoBitrate: 2_000_000, audioBitrate: 64_000 }),
    audio: Object.freeze({ bitrate: 64_000 })
  }),
  small: Object.freeze({
    image: Object.freeze({ maxDimension: 1280, quality: 0.6 }),
    video: Object.freeze({ maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 }),
    audio: Object.freeze({ bitrate: 48_000 })
  })
})

export const DEFAULT_PRESET = 'balanced'
export const PRESET_NAMES = Object.freeze(Object.keys(PRESETS))

export function resolvePreset(preset) {
  if (preset && typeof preset === 'object') return preset
  return PRESETS[preset] ?? PRESETS[DEFAULT_PRESET]
}

export function mimeCategory(mimeType) {
  const type = String(mimeType ?? '').toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  return 'file'
}

const EXTENSION_MIME = Object.freeze({
  avif: 'image/avif',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  opus: 'audio/opus',
  pdf: 'application/pdf',
  txt: 'text/plain',
  json: 'application/json',
  md: 'text/markdown'
})

const MIME_EXTENSION = Object.freeze({
  'image/avif': 'avif',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'audio/webm': 'weba',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/json': 'json',
  'text/markdown': 'md'
})

export function guessMimeType(fileName) {
  const extension = String(fileName ?? '').split('.').pop()?.toLowerCase()
  return EXTENSION_MIME[extension] ?? 'application/octet-stream'
}

export function extensionForMime(mimeType) {
  return MIME_EXTENSION[String(mimeType ?? '').toLowerCase()] ?? 'bin'
}

/** Replace a file name's extension so it matches the encoded MIME type. */
export function fileNameForMime(name, mimeType) {
  const original = String(name ?? 'attachment')
  // Keep the original name when the type did not change (e.g. text/plain).
  if (guessMimeType(original) === mimeType) return original
  const base = original.replace(/\.[^./\\]+$/, '') || 'attachment'
  return `${base}.${extensionForMime(mimeType)}`
}
