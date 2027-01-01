/**
 * Pure helpers for choosing among encrypted video renditions. Rendition
 * metadata travels inside the E2EE attachment manifest; the server only sees
 * opaque attachment blobs.
 */
import { PRESETS } from './presets.js'
import { normalizeAttachmentVariants } from '../chat/message-envelope.js'
import { isRetainedOriginalVideo } from './video-codec-profiles.js'

export const VIDEO_PRESET_ORDER = Object.freeze(['high', 'balanced', 'small'])
export const VIDEO_QUALITY_MARGIN = 1.5

const isPositive = (value) => Number.isFinite(value) && value > 0
const presetRank = (preset) => VIDEO_PRESET_ORDER.indexOf(preset)

/**
 * Validates a variant update from a peer. Only the original attachment sender
 * may append renditions, only for new adaptive videos (with a primary preset),
 * and only rungs lower than the primary quality.
 */
export function authorizeIncomingVideoVariants({
  senderId = null,
  originalSenderId = null,
  primaryPreset = null,
  originalRetained = false,
  variants = []
} = {}) {
  if (!originalSenderId || String(senderId ?? '') !== String(originalSenderId)) return []
  if (!originalRetained && !VIDEO_PRESET_ORDER.includes(primaryPreset)) return []
  const primaryRank = originalRetained ? -1 : presetRank(primaryPreset)
  return normalizeAttachmentVariants(variants).filter((variant) => (
    presetRank(variant.preset) > primaryRank
  ))
}

/** Merges normalized variant metadata across manifests/updates. */
export function mergeAttachmentVariantMetadata(existing, incoming) {
  return normalizeAttachmentVariants([
    ...normalizeAttachmentVariants(existing),
    ...normalizeAttachmentVariants(incoming)
  ])
}
const presetBitrate = (preset) => Number(PRESETS[preset]?.video?.videoBitrate) || 0
const plaintextSize = (meta) => Number(meta?.originalPlaintextSize ?? meta?.size) || 0

const measuredBitrate = (meta, duration) => {
  const size = plaintextSize(meta)
  return isPositive(size) && isPositive(duration) ? (size * 8) / duration : 0
}

const primaryPresetFor = (item) => {
  if (VIDEO_PRESET_ORDER.includes(item?.videoPreset)) return item.videoPreset
  const variants = Array.isArray(item?.variants) ? item.variants : []
  const ranks = variants
    .map((variant) => presetRank(variant?.preset))
    .filter((rank) => rank >= 0)
  if (ranks.length > 0) {
    return VIDEO_PRESET_ORDER[Math.max(0, Math.min(...ranks) - 1)] ?? 'high'
  }
  return null
}

const variantBitrate = (variant, duration) => {
  const target = presetBitrate(variant?.preset)
  const measured = measuredBitrate(variant, duration)
  return Math.max(target, measured)
}

/** Returns available renditions ordered highest quality/bitrate first. */
export function listVideoRenditions (item) {
  if (!item) return []
  const duration = Number(item.duration) || 0
  const retainedOriginal = isRetainedOriginalVideo(item)
  const primaryPreset = primaryPresetFor(item)
  const measuredPrimary = measuredBitrate(item, duration)
  const primaryBitrate = retainedOriginal && measuredPrimary > 0
    ? measuredPrimary
    : primaryPreset
      ? Math.max(presetBitrate(primaryPreset), measuredPrimary)
      : measuredPrimary
  const primary = {
    primary: true,
    preset: primaryPreset,
    bitrateBps: primaryBitrate,
    meta: item
  }
  if (!Array.isArray(item.variants) || item.variants.length === 0) return [primary]
  const variants = []
  const seen = new Set()
  for (const variant of item.variants) {
    const preset = variant?.preset
    if (!VIDEO_PRESET_ORDER.includes(preset)) continue
    if (seen.has(preset)) continue
    if (primaryPreset && presetRank(preset) <= presetRank(primaryPreset)) {
      const distinctFallback = retainedOriginal &&
        preset === primaryPreset &&
        (String(variant.mimeType || '') !== String(item.mimeType || '') ||
          String(variant.videoCodec || '') !== String(item.videoCodec || ''))
      if (!distinctFallback) continue
    }
    if (!variant?.serverAttachmentId || !variant?.inputKey) continue
    if (!Number.isSafeInteger(Number(variant.paddedSize)) || Number(variant.paddedSize) <= 0) continue
    const size = Number(variant.originalPlaintextSize ?? variant.size)
    if (!Number.isSafeInteger(size) || size <= 0) continue
    seen.add(preset)
    variants.push({
      primary: false,
      preset,
      bitrateBps: variantBitrate({ ...variant, size }, duration),
      meta: variant
    })
  }
  variants.sort((a, b) => b.bitrateBps - a.bitrateBps)
  return [primary, ...variants]
}

/** Filters renditions to those the current runtime explicitly reports playable. */
export function listVideoRenditionsForPlayback (item, canPlay) {
  const renditions = listVideoRenditions(item)
  if (renditions.length === 0 || typeof canPlay !== 'function') return renditions
  const playable = renditions.filter((rendition) => canPlay(rendition.meta, {
    primary: rendition.primary
  }))
  return playable.length > 0 ? playable : [renditions[0]]
}

/** Builds the stream metadata passed to the service-worker handshake. */
export function streamMetaForRendition (item, rendition) {
  if (!rendition || rendition.primary) return item
  const variant = rendition.meta
  const size = Number(variant.originalPlaintextSize ?? variant.size)
  const paddedSize = Number(variant.paddedSize)
  const encryptedSize = Number(variant.encryptedSize) ||
    paddedSize + 56 + 16 * Math.ceil(paddedSize / 16384)
  return {
    ...item,
    serverAttachmentId: variant.serverAttachmentId,
    inputKey: variant.inputKey,
    size,
    originalPlaintextSize: size,
    paddedSize,
    encryptedSize,
    mimeType: variant.mimeType || item.mimeType || 'video/mp4',
    width: variant.width ?? item.width ?? null,
    height: variant.height ?? item.height ?? null,
    videoPreset: variant.preset,
    videoCodec: variant.videoCodec ?? null,
    audioCodec: variant.audioCodec ?? null,
    activeVariant: variant
  }
}

/** Chooses the closest available lower rendition for a manual preference. */
export function renditionForManualPreset (renditions, preset) {
  if (!Array.isArray(renditions) || renditions.length === 0) return null
  const wantedRank = presetRank(preset)
  if (wantedRank < 0) return renditions[0]
  const exact = renditions.find((rendition) => rendition.preset === preset)
  if (exact) return exact
  const lower = renditions
    .filter((rendition) => presetRank(rendition.preset) > wantedRank)
    .sort((a, b) => presetRank(a.preset) - presetRank(b.preset))[0]
  return lower ?? renditions[renditions.length - 1]
}

/**
 * Auto selection: smoothness-first with a 1.5x safety margin. Cellular or
 * unknown connections start at the lowest ready rendition until measured
 * throughput proves a higher one is sustainable.
 */
export function chooseVideoRendition ({
  item,
  preference = 'auto',
  network = null,
  measuredRateBps = 0,
  canPlay = null
} = {}) {
  const renditions = listVideoRenditionsForPlayback(item, canPlay)
  if (renditions.length === 0) return null
  if (renditions.length === 1) return renditions[0]
  if (preference && preference !== 'auto') {
    return renditionForManualPreset(renditions, preference)
  }
  const lowest = renditions[renditions.length - 1]
  if (network?.saveData === true) return lowest
  const measured = isPositive(measuredRateBps) ? measuredRateBps : 0
  const downlink = Number(network?.downlink)
  const reported = isPositive(downlink) ? downlink * 1_000_000 : 0
  const effectiveType = String(network?.effectiveType ?? '')
  const cellular = network?.type === 'cellular' ||
    /^(slow-2g|2g|3g)$/.test(effectiveType)
  if (measured <= 0 && (cellular || !reported)) return lowest
  const effectiveRate = measured > 0 ? measured : reported
  const sustainable = renditions.find((rendition) => (
    rendition.bitrateBps > 0 &&
    rendition.bitrateBps * VIDEO_QUALITY_MARGIN <= effectiveRate
  ))
  return sustainable ?? lowest
}

/** Returns the next lower untried rendition for a mid-play downshift. */
export function nextLowerVideoRendition (renditions, currentPreset, triedPresets = []) {
  if (!Array.isArray(renditions)) return null
  const currentIndex = renditions.findIndex((rendition) => rendition.preset === currentPreset)
  if (currentIndex < 0) return null
  const tried = triedPresets instanceof Set ? triedPresets : new Set(triedPresets)
  for (let index = currentIndex + 1; index < renditions.length; index += 1) {
    const candidate = renditions[index]
    if (candidate?.preset && !tried.has(candidate.preset)) return candidate
  }
  return null
}
