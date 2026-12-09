import { resolvePreset } from '../presets.js'
import { throwIfAborted } from '../util.js'

const IMAGE_ENCODERS = Object.freeze(['image/avif', 'image/webp', 'image/jpeg'])

/** Scale a bitmap down to fit `maxDimension`, never up. */
export function fitWithin(width, height, maxDimension) {
  const w = Math.max(1, Number(width) || 1)
  const h = Math.max(1, Number(height) || 1)
  const max = Math.max(1, Number(maxDimension) || Math.max(w, h))
  const scale = Math.min(1, max / Math.max(w, h))
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

/** Offscreen canvas when available, else a DOM canvas, else null. */
export function createCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height)
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }
  return null
}

/** Encodes a canvas, resolving null when the browser cannot produce `type`. */
export async function canvasToBlob(canvas, type, quality) {
  if (typeof canvas?.convertToBlob === 'function') {
    try {
      return await canvas.convertToBlob({ type, quality })
    } catch {
      return null
    }
  }
  if (typeof canvas?.toBlob === 'function') {
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality))
  }
  return null
}

/**
 * Draws and encodes a bitmap. Returns null when the requested codec is not
 * supported so callers can walk the fallback chain.
 */
export async function encodeImage(bitmap, type, quality, width, height) {
  const canvas = createCanvas(width, height)
  const context = canvas?.getContext?.('2d')
  if (!context) return null
  if (type === 'image/jpeg') {
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
  }
  context.drawImage(bitmap, 0, 0, width, height)
  const blob = await canvasToBlob(canvas, type, quality)
  if (!blob) return null
  // A browser that cannot encode the requested type silently emits PNG.
  if (blob.type && blob.type !== type) return null
  return blob
}

/**
 * Transcodes an image to the smallest supported of AVIF → WebP → JPEG at the
 * preset's dimension and quality.
 *
 * @param {Blob} file
 * @param {string | object} [preset]
 * @param {{ signal?: AbortSignal, onProgress?: (event: { percent: number, stage: string }) => void, createBitmap?: typeof createImageBitmap }} [options]
 */
export async function transcodeImage(file, preset, options = {}) {
  const target = resolvePreset(preset).image
  const { signal, onProgress, createBitmap = globalThis.createImageBitmap } = options
  throwIfAborted(signal)
  if (typeof createBitmap !== 'function') throw new Error('Image decoding is unavailable')

  onProgress?.({ percent: 0, stage: 'probing' })
  const bitmap = await createBitmap(file)
  try {
    throwIfAborted(signal)
    const { width, height } = fitWithin(bitmap.width, bitmap.height, target.maxDimension)
    onProgress?.({ percent: 20, stage: 'transcoding' })
    for (const type of IMAGE_ENCODERS) {
      throwIfAborted(signal)
      const blob = await encodeImage(bitmap, type, target.quality, width, height)
      if (blob) {
        onProgress?.({ percent: 100, stage: 'transcoding' })
        return { blob, mimeType: blob.type || type, width, height }
      }
    }
    throw new Error('No supported image encoder')
  } finally {
    bitmap.close?.()
  }
}
