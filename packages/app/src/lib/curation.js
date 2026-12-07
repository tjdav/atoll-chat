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
  const all = await db.getAll('attachments')
  const filtered = all
    .filter((a) => a && (!roomId || a.roomId === roomId))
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
 * Fetch a link preview via X25519 sealed envelope (`link-preview-v1`) when the
 * server advertises `link_preview_key` in capabilities; gracefully degrades offline.
 */
export async function fetchLinkPreview(url, { capabilities, chat, fetchFn = globalThis.fetch } = {}) {
  const parsed = new URL(url)
  const caps = capabilities?.get?.() ?? {}
  const publicKey = caps.link_preview_key ?? null

  if (publicKey && typeof chat?.linkPreview === 'function' && typeof fetchFn === 'function') {
    try {
      const envelope = await chat.linkPreview(parsed.href, publicKey)
      const token = getSessionToken()
      const res = await fetchFn('/api/v1/link-preview/proxy', {
        method: 'POST',
        headers: token
          ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
          : { 'content-type': 'application/json' },
        body: JSON.stringify(envelope)
      })
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        return {
          url: parsed.href,
          hostname: parsed.hostname,
          title: data.title || parsed.hostname,
          description: data.description || '',
          sealed: true
        }
      }
    } catch {
      // Fall through to metadata-only preview
    }
  }

  return {
    url: parsed.href,
    hostname: parsed.hostname,
    title: parsed.hostname,
    description: parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : 'Direct link',
    sealed: false
  }
}
