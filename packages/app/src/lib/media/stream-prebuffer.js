/**
 * Pure sizing helpers for encrypted video streaming prebuffering. The viewer
 * uses these to wait for a short animated-buffer window before playback, then
 * keeps a stream-wide lookahead window queued in the service worker.
 */

export const STREAM_MIN_PLAYBACK_LOOKAHEAD_BYTES = 4 * 1024 * 1024
export const STREAM_MAX_LOOKAHEAD_BYTES = 24 * 1024 * 1024
export const STREAM_PLAYBACK_LEAD_SECONDS = 3
export const STREAM_MIN_PREBUFFER_BYTES = 1024 * 1024
export const STREAM_MAX_INITIAL_PREBUFFER_BYTES = 12 * 1024 * 1024
export const STREAM_MAX_PREBUFFER_BYTES = 24 * 1024 * 1024
export const STREAM_REFILL_MIN_BYTES = 4 * 1024 * 1024
export const STREAM_REFILL_MAX_BYTES = 12 * 1024 * 1024
export const STREAM_FALLBACK_MAX_BYTES = 64 * 1024 * 1024
const STREAM_PREBUFFER_SECONDS = 3

const isPositive = (value) => Number.isFinite(value) && value > 0

export function streamPlaybackLookaheadBytes({ remaining, bitrate = 0, prebufferBytes = 0 }) {
  if (!isPositive(remaining)) return 0
  const bitrateLead = isPositive(bitrate)
    ? Math.ceil(bitrate * STREAM_PLAYBACK_LEAD_SECONDS)
    : STREAM_MIN_PLAYBACK_LOOKAHEAD_BYTES
  const desired = Math.max(
    STREAM_MIN_PLAYBACK_LOOKAHEAD_BYTES,
    Math.min(STREAM_MAX_LOOKAHEAD_BYTES, Math.max(bitrateLead, prebufferBytes))
  )
  return Math.min(remaining, desired)
}

export function streamByteOffset({ totalSize, duration, seconds }) {
  if (!isPositive(totalSize) || !isPositive(duration)) return 0
  const fraction = Math.max(0, Math.min(1, (Number(seconds) || 0) / duration))
  return Math.max(0, Math.min(totalSize - 1, Math.floor(fraction * totalSize)))
}

export function initialStreamPrebuffer({ totalSize, duration }) {
  const hasSize = isPositive(totalSize)
  const bitrate = hasSize && isPositive(duration) ? totalSize / duration : 0
  const minLead = Math.min(hasSize ? totalSize : STREAM_MIN_PREBUFFER_BYTES, STREAM_MIN_PREBUFFER_BYTES)
  const cap = Math.min(
    hasSize ? totalSize : STREAM_MAX_INITIAL_PREBUFFER_BYTES,
    STREAM_MAX_INITIAL_PREBUFFER_BYTES
  )
  const bytes = bitrate > 0
    ? Math.max(minLead, Math.min(cap, Math.ceil(bitrate * STREAM_PREBUFFER_SECONDS)))
    : Math.min(cap, 4 * 1024 * 1024)
  return { bitrate, bytes }
}

export function raisedStreamPrebuffer({ bytes, bitrate, duration, totalSize, rateBps }) {
  if (!isPositive(bitrate) || !isPositive(duration)) return bytes
  if (!isPositive(rateBps) || rateBps >= bitrate * 1.15) return bytes
  const hasSize = isPositive(totalSize)
  const cap = Math.min(
    hasSize ? totalSize : STREAM_MAX_PREBUFFER_BYTES,
    STREAM_MAX_PREBUFFER_BYTES
  )
  const needed = Math.ceil(Math.min(
    hasSize ? totalSize : Number.MAX_SAFE_INTEGER,
    (bitrate * 1.15 - rateBps) * duration + bitrate * 1.5
  ))
  return Math.max(bytes, Math.min(cap, Math.max(needed, bytes)))
}

export function needsFullFilePrebuffer({ bitrate, duration, totalSize, rateBps }) {
  if (!isPositive(bitrate) || !isPositive(duration) || !isPositive(totalSize)) return false
  if (!isPositive(rateBps) || rateBps >= bitrate * 1.15) return false
  const needed = Math.ceil(
    (bitrate * 1.15 - rateBps) * duration + bitrate * 1.5
  )
  return needed >= totalSize
}

export function streamRefillBytes({ remaining, bitrate }) {
  if (!isPositive(remaining)) return 0
  const target = isPositive(bitrate)
    ? Math.max(STREAM_REFILL_MIN_BYTES, Math.min(STREAM_REFILL_MAX_BYTES, Math.ceil(bitrate * 2.5)))
    : STREAM_REFILL_MIN_BYTES
  return Math.min(remaining, target)
}
