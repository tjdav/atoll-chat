import { canvasToBlob, createCanvas } from './transcode/image.js'
import { throwIfAborted } from './util.js'

/**
 * Extracts a poster frame from a video. Returns null when the DOM video
 * element is unavailable or the file cannot be decoded.
 *
 * @param {Blob} videoFile
 * @param {number} [atTimeMs]
 * @param {{ signal?: AbortSignal, documentRef?: Document }} [options]
 */
export async function extractPoster(videoFile, atTimeMs = 1000, options = {}) {
  const { signal, documentRef = globalThis.document } = options
  throwIfAborted(signal)
  if (!documentRef?.createElement) return null

  const video = documentRef.createElement('video')
  const url = URL.createObjectURL(videoFile)
  video.preload = 'metadata'
  video.muted = true
  video.playsInline = true

  try {
    video.src = url
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve
      video.onerror = () => reject(new Error('Video metadata could not be read'))
    })
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    if (!(duration > 0)) return null

    const target = Math.min(Math.max(0, atTimeMs / 1000), Math.max(0, duration - 0.05))
    video.currentTime = target
    await new Promise((resolve, reject) => {
      video.onseeked = resolve
      video.onerror = () => reject(new Error('Video frame could not be read'))
    })
    throwIfAborted(signal)

    const canvas = createCanvas(video.videoWidth || 640, video.videoHeight || 360)
    const context = canvas?.getContext?.('2d')
    if (!context) return null
    context.drawImage(video, 0, 0)
    return await canvasToBlob(canvas, 'image/jpeg', 0.8)
  } catch {
    return null
  } finally {
    // Detach the source and reset the element BEFORE revoking the URL:
    // revoking while a load is in flight makes Firefox log a NetworkError.
    video.onloadedmetadata = null
    video.onseeked = null
    video.onerror = null
    video.removeAttribute?.('src')
    video.load?.()
    URL.revokeObjectURL(url)
  }
}
