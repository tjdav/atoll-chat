import { guessMimeType, mimeCategory } from './presets.js'
import { throwIfAborted } from './util.js'

const probeMediaElement = (file, category, documentRef) => new Promise((resolve) => {
  if (!documentRef?.createElement) return resolve({})
  const element = documentRef.createElement(category === 'video' ? 'video' : 'audio')
  const url = URL.createObjectURL(file)
  let settled = false
  const finish = (meta) => {
    if (settled) return
    settled = true
    URL.revokeObjectURL(url)
    element.removeAttribute?.('src')
    element.load?.()
    resolve(meta)
  }
  element.preload = 'metadata'
  element.onloadedmetadata = () => finish(category === 'video'
    ? {
        width: element.videoWidth || null,
        height: element.videoHeight || null,
        duration: Number.isFinite(element.duration) ? element.duration : null
      }
    : { duration: Number.isFinite(element.duration) ? element.duration : null })
  element.onerror = () => finish({})
  element.src = url
})

/**
 * Detects the media category and cheap metadata without a full decode.
 *
 * @param {File | Blob} file
 * @param {{ signal?: AbortSignal, createBitmap?: typeof createImageBitmap, documentRef?: Document }} [options]
 */
export async function probe(file, options = {}) {
  const {
    signal,
    createBitmap = globalThis.createImageBitmap,
    documentRef = globalThis.document
  } = options
  throwIfAborted(signal)

  const declared = String(file?.type ?? '').trim().toLowerCase()
  const guessed = guessMimeType(file?.name)
  const mimeType = declared && declared !== 'application/octet-stream'
    ? declared
    : (guessed && guessed !== 'application/octet-stream' ? guessed : (declared || guessed))
  const category = mimeCategory(mimeType)
  const base = { category, mimeType, size: file?.size ?? 0 }

  if (category === 'image' && typeof createBitmap === 'function') {
    try {
      const bitmap = await createBitmap(file)
      try {
        return { ...base, width: bitmap.width, height: bitmap.height }
      } finally {
        bitmap.close?.()
      }
    } catch {
      return base
    }
  }

  if (category === 'video' || category === 'audio') {
    throwIfAborted(signal)
    return { ...base, ...(await probeMediaElement(file, category, documentRef)) }
  }

  return base
}
