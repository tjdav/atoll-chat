import { canvasToBlob, createCanvas } from './transcode/image.js'
import { isAbortError, throwIfAborted } from './util.js'

const loadImageElement = async (source, { documentRef, signal }) => {
  if (!documentRef?.createElement || typeof globalThis.URL?.createObjectURL !== 'function') {
    throw new Error('Image decoding is unavailable')
  }
  const url = URL.createObjectURL(source)
  const image = documentRef.createElement('img')
  try {
    image.decoding = 'async'
    await new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        settled = true
        image.onload = null
        image.onerror = null
        signal?.removeEventListener?.('abort', onAbort)
      }
      const onAbort = () => {
        if (settled) return
        cleanup()
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      }
      image.onload = () => {
        if (settled) return
        cleanup()
        resolve()
      }
      image.onerror = () => {
        if (settled) return
        cleanup()
        reject(new Error('Image could not be decoded'))
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      image.src = url
      if (image.complete && image.naturalWidth > 0) image.onload()
    })
    throwIfAborted(signal)
    const width = image.naturalWidth || image.width
    const height = image.naturalHeight || image.height
    if (!(width > 0 && height > 0)) throw new Error('Image has no dimensions')
    return {
      image,
      width,
      height,
      close: () => {
        image.onload = null
        image.onerror = null
        image.removeAttribute?.('src')
      }
    }
  } catch (error) {
    image.onload = null
    image.onerror = null
    image.removeAttribute?.('src')
    throw error
  } finally {
    URL.revokeObjectURL(url)
  }
}

const decodeSource = async (source, options) => {
  const { createBitmap = globalThis.createImageBitmap, documentRef = globalThis.document, signal } = options
  if (typeof createBitmap === 'function') {
    try {
      const bitmap = await createBitmap(source)
      if (bitmap) {
        return {
          image: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => bitmap.close?.()
        }
      }
    } catch (error) {
      if (isAbortError(error)) throw error
    }
  }
  return loadImageElement(source, { documentRef, signal })
}

/**
 * 128×128 cover-fit thumbnail, WebP with a JPEG fallback.
 *
 * @param {Blob} source
 * @param {{ size?: number, quality?: number, signal?: AbortSignal, createBitmap?: typeof createImageBitmap, documentRef?: Document }} [options]
 */
export async function generateThumbnail(source, options = {}) {
  const {
    size = 128,
    quality = 0.8,
    signal
  } = options
  throwIfAborted(signal)
  const decoded = await decodeSource(source, options)
  try {
    throwIfAborted(signal)
    const canvas = createCanvas(size, size)
    const context = canvas?.getContext?.('2d')
    if (!context) throw new Error('Canvas is unavailable')

    const scale = Math.max(size / decoded.width, size / decoded.height)
    const width = decoded.width * scale
    const height = decoded.height * scale
    context.drawImage(decoded.image, (size - width) / 2, (size - height) / 2, width, height)

    for (const type of ['image/webp', 'image/jpeg']) {
      const blob = await canvasToBlob(canvas, type, quality)
      if (blob && (!blob.type || blob.type === type)) return blob
    }
    throw new Error('Thumbnail encoding is unavailable')
  } finally {
    decoded.close?.()
  }
}
