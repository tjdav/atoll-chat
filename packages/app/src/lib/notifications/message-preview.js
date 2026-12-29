/**
 * Message notification preview content and normalization.
 *
 * Preview payloads are encrypted per recipient subscription by
 * `notification-preview.js`; this module only derives the bounded plaintext
 * object from message metadata the sender already has locally.
 */

export const MESSAGE_PREVIEW_MAX_CHARS = 160
export const MESSAGE_PREVIEW_TTL_MS = 5 * 60_000

/**
 * Collapses a message body to one line of plain text and strips basic
 * markdown syntax. Returns '' when nothing usable remains.
 *
 * @param {unknown} raw
 * @param {{ max?: number }} [options]
 * @returns {string}
 */
export function normalizePreviewText(raw, { max = MESSAGE_PREVIEW_MAX_CHARS } = {}) {
  let text = String(raw ?? '')
    // Fenced code blocks: keep their content, drop the fence markers.
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, ' $1 ')
    .replace(/```/g, ' ')
    // Images and links: keep their labels, drop destinations.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Headings, blockquotes and list markers at line starts.
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, '')
    // Inline code and emphasis markers.
    .replace(/[`*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`
}

/**
 * Maps a message's rich metadata to a preview kind and optional text.
 * Disappearing messages never carry their body.
 *
 * @param {{ plaintext?: unknown, attachments?: Array<{ mimeType?: string, contentType?: string }>,
 *   voice?: unknown, sticker?: unknown, disappearing?: boolean }} [message]
 * @returns {{ previewKind: 'text' | 'photo' | 'video' | 'voice' | 'attachment' | 'generic', text: string }}
 */
export function previewContentForMessage({
  plaintext = '',
  attachments = [],
  voice = null,
  sticker = null,
  disappearing = false
} = {}) {
  if (disappearing) return { previewKind: 'generic', text: '' }

  const text = normalizePreviewText(plaintext)
  if (text) return { previewKind: 'text', text }

  if (voice) return { previewKind: 'voice', text: '' }
  if (sticker) return { previewKind: 'generic', text: '' }

  const first = Array.isArray(attachments) ? attachments[0] : null
  if (first) {
    const mime = String(first.mimeType ?? first.contentType ?? '').toLowerCase()
    if (mime.startsWith('image/')) return { previewKind: 'photo', text: '' }
    if (mime.startsWith('video/')) return { previewKind: 'video', text: '' }
    if (mime.startsWith('audio/')) return { previewKind: 'voice', text: '' }
    return { previewKind: 'attachment', text: '' }
  }

  return { previewKind: 'generic', text: '' }
}

/**
 * Builds the plaintext payload encrypted for one message notification.
 *
 * @param {object} input
 * @param {string} input.previewId
 * @param {string} input.roomId
 * @param {string} [input.senderName]
 * @param {string} [input.roomName]
 * @param {boolean} [input.direct]
 * @param {unknown} [input.plaintext]
 * @param {Array<object>} [input.attachments]
 * @param {unknown} [input.voice]
 * @param {unknown} [input.sticker]
 * @param {boolean} [input.disappearing]
 * @param {number} [input.now]
 * @returns {{ previewId: string, payload: object, expiresAt: string }}
 */
export function buildMessagePreviewPayload({
  previewId,
  roomId,
  senderName = '',
  roomName = '',
  direct = false,
  plaintext = '',
  attachments = [],
  voice = null,
  sticker = null,
  disappearing = false,
  now = Date.now()
}) {
  const sender = String(senderName ?? '').trim().replace(/\s+/g, ' ').slice(0, 100)
  const room = String(roomName ?? '').trim().replace(/\s+/g, ' ').slice(0, 100)
  const { previewKind, text } = previewContentForMessage({
    plaintext,
    attachments,
    voice,
    sticker,
    disappearing
  })
  const expiresAt = new Date(now + MESSAGE_PREVIEW_TTL_MS).toISOString()
  return {
    previewId,
    expiresAt,
    payload: {
      v: 2,
      kind: 'message',
      previewId,
      roomId,
      senderName: sender,
      roomName: room,
      direct: Boolean(direct),
      previewKind,
      text,
      expiresAt
    }
  }
}
