import { canvasToBlob, createCanvas } from './transcode/image.js'
import { abortError, throwIfAborted } from './util.js'

const waitForMediaEvent = (video, events, { timeoutMs = 5000, signal } = {}) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(abortError())
    return
  }
  let settled = false
  let timer = null
  const finish = (fn) => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    for (const event of events) video[`on${event}`] = null
    video.onerror = null
    signal?.removeEventListener?.('abort', onAbort)
    fn()
  }
  const onAbort = () => finish(() => reject(abortError()))
  for (const event of events) video[`on${event}`] = () => finish(resolve)
  video.onerror = () => finish(() => reject(new Error('Video could not be read')))
  if (signal) signal.addEventListener?.('abort', onAbort, { once: true })
  if (timeoutMs > 0) {
    timer = setTimeout(() => finish(() => reject(new Error('Video read timed out'))), timeoutMs)
    timer?.unref?.()
  }
})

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
  video.setAttribute?.('aria-hidden', 'true')
  if (video.style) {
    video.style.position = 'fixed'
    video.style.width = '1px'
    video.style.height = '1px'
    video.style.opacity = '0'
    video.style.pointerEvents = 'none'
  }
  const host = documentRef.body
  let attached = false

  try {
    if (host?.appendChild) {
      try {
        host.appendChild(video)
        attached = true
      } catch {}
    }
    video.src = url
    await waitForMediaEvent(video, ['loadedmetadata'], { timeoutMs: 5000, signal })
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    if (!(duration > 0)) return null

    const target = Math.min(Math.max(0, atTimeMs / 1000), Math.max(0, duration - 0.05))
    if (target > 0) {
      video.currentTime = target
      await waitForMediaEvent(video, ['seeked'], { timeoutMs: 5000, signal })
    } else if (!(video.readyState >= 2)) {
      await waitForMediaEvent(video, ['loadeddata', 'canplay'], { timeoutMs: 5000, signal })
    }
    throwIfAborted(signal)

    const canvas = createCanvas(video.videoWidth || 640, video.videoHeight || 360)
    const context = canvas?.getContext?.('2d')
    if (!context) return null
    context.drawImage(video, 0, 0)
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.8)
    return blob
  } catch {
    return null
  } finally {
    // Detach the source and reset the element BEFORE revoking the URL:
    // revoking while a load is in flight makes Firefox log a NetworkError.
    video.onloadedmetadata = null
    video.onloadeddata = null
    video.oncanplay = null
    video.onseeked = null
    video.onerror = null
    video.removeAttribute?.('src')
    try {
      video.load?.()
    } catch {}
    if (attached) {
      try {
        video.remove?.()
      } catch {}
    }
    URL.revokeObjectURL(url)
  }
}
