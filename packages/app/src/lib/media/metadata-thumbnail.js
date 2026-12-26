import { throwIfAborted } from './util.js'

const IMAGE_MIME = /^image\/(?:jpeg|jpg|png|webp|gif|avif|bmp)$/i
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

const normalizeMime = (value) => {
  const mime = String(value ?? '').trim().toLowerCase()
  if (mime === 'image/jpg') return 'image/jpeg'
  return mime
}

const imageKindRank = (kind) => {
  if (kind === 'coverFront') return 0
  if (kind === 'coverBack') return 2
  return 1
}

const toCandidate = (image, maxBytes) => {
  const data = image?.data
  if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > maxBytes) return null
  const mimeType = normalizeMime(image?.mimeType ?? image?.mime)
  const name = String(image?.name ?? '')
  const usableMime = IMAGE_MIME.test(mimeType) ? mimeType : ''
  if (!usableMime && !/^cover\.(?:jpe?g|png|webp)$/i.test(name)) return null
  const type = usableMime || 'image/jpeg'
  return {
    blob: new Blob([data], { type }),
    mimeType: type,
    kind: image?.kind ?? 'unknown',
    name
  }
}

const collectCandidates = (tags, maxBytes) => {
  const candidates = []
  const seen = new Set()
  const add = (image, { sort = true } = {}) => {
    const key = image?.data
    if (!key || seen.has(key)) return
    seen.add(key)
    const candidate = toCandidate(image, maxBytes)
    if (candidate) candidates.push(candidate)
  }

  const images = Array.isArray(tags?.images) ? tags.images : []
  if (images.length > 0) {
    const ordered = images
      .map((image, index) => ({ image, index }))
      .sort((a, b) => imageKindRank(a.image?.kind) - imageKindRank(b.image?.kind) || a.index - b.index)
    for (const { image } of ordered) add(image)
  }

  const raw = tags?.raw && typeof tags.raw === 'object' ? tags.raw : null
  if (raw) {
    for (const [key, value] of Object.entries(raw)) {
      const entries = Array.isArray(value) ? value : [value]
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || !(entry.data instanceof Uint8Array)) continue
        const mimeType = normalizeMime(entry.mimeType ?? entry.mime)
        const name = String(entry.name ?? key ?? '')
        const looksLikeImage = IMAGE_MIME.test(mimeType) || /^cover\.(?:jpe?g|png|webp)$/i.test(name)
        if (!looksLikeImage) continue
        add({
          data: entry.data,
          mimeType: mimeType || 'image/jpeg',
          kind: 'unknown',
          name
        })
      }
    }
  }

  return candidates
}

/**
 * Extracts embedded cover/poster images from a video container using Mediabunny.
 * Only container metadata is read; no audio/video decoding or WebCodecs is needed.
 *
 * @param {File | Blob} file
 * @param {{ signal?: AbortSignal, maxBytes?: number, load?: () => Promise<object> }} [options]
 * @returns {Promise<Array<{ blob: Blob, mimeType: string, kind: string, name: string }>>}
 */
export async function extractMetadataThumbnails(file, options = {}) {
  const {
    signal,
    maxBytes = DEFAULT_MAX_BYTES,
    load = () => import('mediabunny')
  } = options
  throwIfAborted(signal)
  if (!file || typeof file.slice !== 'function') return []

  let mediabunny
  try {
    mediabunny = await load()
  } catch {
    return []
  }
  const { Input, BlobSource, MP4, QTFF, WEBM, MATROSKA } = mediabunny ?? {}
  if (!Input || !BlobSource) return []

  const formats = [MP4, QTFF, WEBM, MATROSKA].filter(Boolean)
  const input = new Input({
    source: new BlobSource(file),
    formats
  })
  try {
    throwIfAborted(signal)
    const tags = await input.getMetadataTags()
    throwIfAborted(signal)
    return collectCandidates(tags, maxBytes)
  } catch {
    return []
  } finally {
    try {
      input.dispose?.()
    } catch {}
  }
}

/**
 * Returns the preferred embedded cover/poster image, or null.
 *
 * @param {File | Blob} file
 * @param {{ signal?: AbortSignal, maxBytes?: number, load?: () => Promise<object> }} [options]
 */
export async function extractMetadataThumbnail(file, options = {}) {
  const candidates = await extractMetadataThumbnails(file, options)
  return candidates[0] ?? null
}
