import { nativePlatform } from '../native-bridges.js'

const SHARE_CHUNK_BYTES = 384 * 1024

export const normalizeSharePayload = (payload = {}) => ({
  title: String(payload.title ?? ''),
  text: String(payload.text ?? ''),
  url: String(payload.url ?? ''),
  files: Array.from(payload.files ?? []).filter(Boolean)
})

const combineShareText = (text, url) => {
  const safeText = String(text ?? '').trim()
  const safeUrl = String(url ?? '').trim()
  if (!safeText) return safeUrl
  if (!safeUrl || safeText.includes(safeUrl)) return safeText
  return `${safeText}\n${safeUrl}`
}

const bytesToBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const stride = 0x8000
  for (let offset = 0; offset < bytes.length; offset += stride) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + stride))
  }
  return globalThis.btoa(binary)
}

const nativeShare = async (native, payload) => {
  const { shareId } = await native.beginShare({
    title: payload.title,
    text: payload.text,
    url: payload.url
  })
  try {
    for (const file of payload.files) {
      const name = file.name || 'shared-file'
      const mimeType = file.type || 'application/octet-stream'
      const { fileId } = await native.beginShareFile({ shareId, name, mimeType })
      for (let offset = 0; offset < file.size; offset += SHARE_CHUNK_BYTES) {
        const slice = file.slice(offset, Math.min(file.size, offset + SHARE_CHUNK_BYTES))
        const data = bytesToBase64(await slice.arrayBuffer())
        await native.appendShareFile({ shareId, fileId, data })
      }
    }
    await native.launchShare({ shareId })
  } catch (error) {
    await native.cancelShare?.({ shareId })?.catch?.(() => {})
    throw error
  }
}

const webShare = async (payload, options = {}) => {
  const nav = options.navigator ?? globalThis.navigator
  const base = {}
  if (payload.title) base.title = payload.title
  if (payload.text) base.text = payload.text
  if (payload.url) base.url = payload.url
  const combined = combineShareText(payload.text, payload.url)

  if (typeof nav?.share === 'function') {
    if (payload.files.length > 0) {
      const data = { ...base, files: payload.files }
      const canShare = typeof nav.canShare !== 'function' || nav.canShare(data)
      if (canShare) {
        try {
          await nav.share(data)
          return { method: 'web' }
        } catch (error) {
          if (error?.name === 'AbortError') return { method: 'cancelled' }
        }
      }
      if (!combined) return { method: 'unsupported' }
    }
    if (payload.files.length === 0 || combined) {
      try {
        await nav.share(base)
        return { method: 'web' }
      } catch (error) {
        if (error?.name === 'AbortError') return { method: 'cancelled' }
      }
    }
  }

  if (combined && typeof nav?.clipboard?.writeText === 'function') {
    try {
      await nav.clipboard.writeText(combined)
      return { method: 'clipboard' }
    } catch {}
  }
  return { method: 'unsupported' }
}

const getNativeShare = async (options = {}) => {
  if (options.native !== undefined) return options.native
  const platform = options.platform ?? nativePlatform()
  if (platform !== 'android' && platform !== 'ios') return null
  const existing = globalThis.Capacitor?.Plugins?.Share
  if (existing) return existing
  if (platform === 'android') {
    try {
      const module = await import('@atoll/capacitor-share')
      return module.Share
    } catch {}
  }
  return null
}

/**
 * Opens the native share sheet on mobile (or Web Share/clipboard on the web).
 * Files are streamed to the native plugin in chunks so large media does not
 * cross the Capacitor bridge as one huge base64 string.
 */
export async function shareContent(payload, options = {}) {
  const normalized = normalizeSharePayload(payload)
  if (!normalized.text && !normalized.url && normalized.files.length === 0) {
    return { method: 'unsupported' }
  }
  const platform = options.platform ?? nativePlatform()
  const native = await getNativeShare({ ...options, platform })
  if (native && typeof native.beginShare === 'function' && typeof native.launchShare === 'function') {
    try {
      await nativeShare(native, normalized)
      return { method: 'native' }
    } catch (error) {
      if (error?.code !== 'UNIMPLEMENTED') return { method: 'error', error }
    }
  }
  return webShare(normalized, options)
}

/** Converts native incoming-share file descriptors into browser File objects. */
export async function incomingFiles(payload, options = {}) {
  const files = []
  const convert = options.convertFileSrc ?? globalThis.Capacitor?.convertFileSrc ?? ((path) => path)
  const fetchImpl = options.fetch ?? globalThis.fetch
  for (const entry of payload?.files ?? []) {
    const source = entry?.url ?? entry?.path
    if (!source) throw new Error(`Missing shared file path for ${entry?.name ?? 'file'}`)
    const url = entry.url ? entry.url : convert(source)
    const response = await fetchImpl(url)
    if (!response.ok) throw new Error(`Could not read ${entry.name ?? 'shared file'}`)
    const blob = await response.blob()
    files.push(new File([blob], entry.name || 'shared-file', {
      type: entry.mimeType || blob.type || 'application/octet-stream'
    }))
  }
  return files
}

export async function discardIncoming(payload, options = {}) {
  if (!payload?.id) return
  const native = await getNativeShare(options)
  await native?.discardShare?.({ id: payload.id })?.catch?.(() => {})
}

/**
 * Subscribes to incoming native shares. Native pending shares stay queued
 * until this runs after authentication, so a cold share survives login.
 */
export async function startIncomingShare(onShare, options = {}) {
  if (typeof onShare !== 'function') return () => {}
  const platform = options.platform ?? nativePlatform()
  if (platform !== 'android' && platform !== 'ios') return () => {}
  const native = await getNativeShare({ ...options, platform })
  if (!native) return () => {}

  const seen = new Set()
  const deliver = (payload) => {
    if (!payload?.id || seen.has(payload.id)) return
    seen.add(payload.id)
    void native.acknowledgeShare?.({ id: payload.id })?.catch?.(() => {})
    onShare(payload)
  }
  let handle = null
  try {
    handle = await native.addListener?.('shareReceived', deliver)
    const pending = await native.takePendingShare?.()
    if (pending?.share) deliver(pending.share)
  } catch {}
  const stop = () => {
    try {
      void handle?.remove?.()
    } catch {}
  }
  if (options.signal) options.signal.addEventListener('abort', stop, { once: true })
  return stop
}

/** Fetches, decrypts and wraps one stored attachment for native sharing. */
export async function attachmentFile(chat, blobCache, meta) {
  if (!meta) throw new Error('No attachment selected')
  let bytes = blobCache?.get?.(meta.id) ?? null
  if (!bytes && typeof chat?.downloadAttachment === 'function') {
    const result = await chat.downloadAttachment(meta, {
      forceRemote: Boolean(meta.serverAttachmentId)
    }).catch(() => null)
    bytes = result?.bytes ?? null
  }
  if (!bytes && typeof chat?.loadAttachmentPreview === 'function') {
    await chat.loadAttachmentPreview(meta).catch(() => null)
    bytes = blobCache?.get?.(meta.id) ?? null
  }
  if (!bytes) throw new Error(`Attachment ${meta.name || meta.id} is unavailable`)
  return new File([bytes], meta.name || meta.id || 'attachment', {
    type: meta.mimeType || 'application/octet-stream'
  })
}
