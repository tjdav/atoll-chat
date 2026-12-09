import { canvasToBlob, createCanvas } from './transcode/image.js'
import { throwIfAborted } from './util.js'

const ID3V1_SIZE = 128

/**
 * Removes ID3v2 (leading) and ID3v1 (trailing) tags from an MP3 byte stream.
 * Returns the input itself when there is nothing to strip.
 *
 * @param {Uint8Array} bytes
 */
export function stripAudioTags(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return bytes
  let start = 0
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = (bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]
    const footer = (bytes[5] & 0x10) !== 0 ? 10 : 0
    start = Math.min(bytes.length, 10 + size + footer)
  }
  let end = bytes.length
  if (end - start >= ID3V1_SIZE
    && bytes[end - 128] === 0x54 && bytes[end - 127] === 0x41 && bytes[end - 126] === 0x47) {
    end -= ID3V1_SIZE
  }
  if (start === 0 && end === bytes.length) return bytes
  return bytes.subarray(start, end)
}

/**
 * Strips metadata by re-encoding. Images are decoded and re-drawn (which drops
 * EXIF/GPS/XMP/IPTC/ICC), audio loses ID3 tags, and everything else is returned
 * untouched (documents are never modified, client spec §9.5).
 *
 * @param {Blob} blob
 * @param {{ signal?: AbortSignal, createBitmap?: typeof createImageBitmap }} [options]
 */
export async function stripMetadata(blob, options = {}) {
  const { signal, createBitmap = globalThis.createImageBitmap } = options
  throwIfAborted(signal)

  if (blob.type.startsWith('image/') && typeof createBitmap === 'function') {
    let bitmap = null
    try {
      bitmap = await createBitmap(blob)
      throwIfAborted(signal)
      const canvas = createCanvas(bitmap.width, bitmap.height)
      const context = canvas?.getContext?.('2d')
      if (!context) return blob
      context.drawImage(bitmap, 0, 0)
      const type = ['image/png', 'image/webp', 'image/jpeg'].includes(blob.type) ? blob.type : 'image/jpeg'
      const stripped = await canvasToBlob(canvas, type, 0.92)
      return stripped && (!stripped.type || stripped.type === type) ? stripped : blob
    } catch (err) {
      if (err?.name === 'AbortError') throw err
      return blob
    } finally {
      bitmap?.close?.()
    }
  }

  if (blob.type.startsWith('audio/')) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const stripped = stripAudioTags(bytes)
    return stripped === bytes ? blob : new Blob([stripped], { type: blob.type })
  }

  return blob
}
