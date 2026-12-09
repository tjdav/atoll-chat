import { canvasToBlob, createCanvas } from './transcode/image.js'
import { throwIfAborted } from './util.js'

/**
 * 128×128 cover-fit thumbnail, WebP with a JPEG fallback.
 *
 * @param {Blob} source
 * @param {{ size?: number, quality?: number, signal?: AbortSignal, createBitmap?: typeof createImageBitmap }} [options]
 */
export async function generateThumbnail(source, options = {}) {
  const {
    size = 128,
    quality = 0.8,
    signal,
    createBitmap = globalThis.createImageBitmap
  } = options
  throwIfAborted(signal)
  if (typeof createBitmap !== 'function') throw new Error('Image decoding is unavailable')

  const bitmap = await createBitmap(source)
  try {
    throwIfAborted(signal)
    const canvas = createCanvas(size, size)
    const context = canvas?.getContext?.('2d')
    if (!context) throw new Error('Canvas is unavailable')

    const scale = Math.max(size / bitmap.width, size / bitmap.height)
    const width = bitmap.width * scale
    const height = bitmap.height * scale
    context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height)

    for (const type of ['image/webp', 'image/jpeg']) {
      const blob = await canvasToBlob(canvas, type, quality)
      if (blob && (!blob.type || blob.type === type)) return blob
    }
    throw new Error('Thumbnail encoding is unavailable')
  } finally {
    bitmap.close?.()
  }
}
