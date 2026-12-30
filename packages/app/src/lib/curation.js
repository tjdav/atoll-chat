import { getSessionToken } from './auth/token-store.js'
const URL_REGEX = /\bhttps?:\/\/[^\s<>()"']+/gi

/**
 * Extract unique HTTP(S) URLs from message plaintext.
 * Strips common trailing punctuation like `.`, `,`, `)`, `!`, `?`.
 */
export function extractLinks(text) {
  if (typeof text !== 'string' || !text) return []
  const matches = text.match(URL_REGEX) ?? []
  const seen = new Set()
  const results = []
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,!?;:)\]]+$/, '')
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
      const normalized = parsed.href
      if (seen.has(normalized)) continue
      seen.add(normalized)
      results.push({
        url: normalized,
        hostname: parsed.hostname,
        pathname: parsed.pathname
      })
    } catch {
      // Ignore malformed URLs
    }
  }
  return results
}

/**
 * Classify an attachment as 'media' (image/video/audio) or 'document'.
 */
export function classifyAttachment(attachment) {
  const mime = String(attachment?.mimeType ?? attachment?.type ?? '').toLowerCase()
  if (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) {
    return 'media'
  }
  const name = String(attachment?.name ?? attachment?.filename ?? '').toLowerCase()
  if (/\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|mov|mp3|ogg|wav|m4a)$/.test(name)) {
    return 'media'
  }
  return 'document'
}

/**
 * Format byte count into human-readable size string.
 */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Read attachments from per-user storage and split into media vs documents.
 */
export async function indexRoomAttachments(db, roomId = null) {
  if (!db || typeof db.getAll !== 'function') return { media: [], documents: [] }
  const [all, messages] = await Promise.all([
    db.getAll('attachments'),
    db.getAll('messages').catch(() => [])
  ])
  const voiceMessageIds = new Set(
    (messages ?? [])
      .filter((message) => message?.voice)
      .map((message) => message.id)
  )
  const filtered = all
    .filter((a) => a && a.messageId && (!roomId || a.roomId === roomId))
    .filter((a) => {
      if (!a.messageId || !voiceMessageIds.has(a.messageId)) return true
      const mime = String(a.mimeType ?? a.type ?? '').toLowerCase()
      return !mime.startsWith('audio/')
    })
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))

  const media = []
  const documents = []
  for (const item of filtered) {
    if (classifyAttachment(item) === 'media') media.push(item)
    else documents.push(item)
  }
  return { media, documents }
}

/**
 * Scan messages in per-user storage and extract deduplicated link entries.
 */
export async function indexRoomLinks(db, roomId = null) {
  if (!db || typeof db.getAll !== 'function') return []
  const all = await db.getAll('messages')
  const filtered = all
    .filter((m) => m && (!roomId || m.roomId === roomId))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))

  const seen = new Set()
  const links = []
  for (const msg of filtered) {
    const extracted = extractLinks(msg.plaintext)
    for (const item of extracted) {
      if (seen.has(item.url)) continue
      seen.add(item.url)
      links.push({
        id: `link-${links.length}-${encodeURIComponent(item.url).slice(0, 32)}`,
        url: item.url,
        hostname: item.hostname,
        pathname: item.pathname,
        roomId: msg.roomId,
        messageId: msg.id,
        sender: msg.sender ?? 'Unknown',
        createdAt: msg.createdAt ?? 0
      })
    }
  }
  return links
}

/**
 * Fetch a link preview through the server's encrypted proxy when the instance
 * advertises a proxy key; gracefully degrades to a domain-only card offline.
 */
export async function fetchLinkPreview(url, { capabilities, fetchFn = globalThis.fetch } = {}) {
  const parsed = new URL(url)
  const caps = (await capabilities?.get?.()) ?? {}
  const publicKey = caps.extension_proxy_key ?? caps.link_preview_key ?? null
  const proxyEnabled = caps.link_preview_proxy_enabled === true

  const { fetchLinkPreview: fetchPreview } = await import('./links/preview.js')
  const preview = await fetchPreview(parsed.href, {
    serverPublicKey: proxyEnabled ? publicKey : null,
    token: getSessionToken(),
    fetchImpl: fetchFn
  })
  return { ...preview, hostname: parsed.hostname, sealed: !preview.fallback }
}
