/**
 * Conversation-list summary (V2-44): unread count, mention flag and the
 * preview line for a room.
 *
 * Preview mapping from client spec §7.2: text, photo, video, voice duration,
 * attachment name or sticker. Tombstoned messages never count as unread and
 * fall back to the previous message for the preview.
 */

const formatDuration = (ms) => {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * One-line preview for a message row plus its attachments.
 *
 * @param {{ plaintext?: string | null, voice?: object | string | null,
 *   sticker?: object | string | null }} row
 * @param {{ mimeType?: string, contentType?: string, name?: string, fileName?: string }[]} [attachments]
 * @returns {string}
 */
export function previewForMessage(row, attachments = []) {
  const text = String(row?.plaintext ?? '').trim()
  if (text) return text

  let voice = row?.voice
  if (typeof voice === 'string') {
    try { voice = JSON.parse(voice) } catch { voice = null }
  }
  if (voice) return `🎤 ${formatDuration(voice.durationMs)}`

  if (row?.sticker) return 'Sticker'

  const first = attachments?.[0]
  if (first) {
    const mime = String(first.mimeType ?? first.contentType ?? '')
    if (mime.startsWith('image/')) return '📷 Photo'
    if (mime.startsWith('video/')) return '📹 Video'
    if (mime.startsWith('audio/')) return '🎤 Voice message'
    return `📎 ${first.name ?? first.fileName ?? 'File'}`
  }
  return ''
}

const parseMentions = (value) => {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Summarizes a room's messages.
 *
 * @param {object[]} rows message rows (any order)
 * @param {{ lastReadMessageId?: string | null, selfId?: string | null,
 *   attachmentsByMessage?: Map<string, object[]>, previewLimit?: number }} [options]
 * @returns {{ unread: number, mention: boolean, preview: string }}
 */
export function summarizeRoom(rows = [], {
  lastReadMessageId = null,
  selfId = null,
  attachmentsByMessage = new Map(),
  previewLimit = 120
} = {}) {
  const isSelf = (senderId) => senderId === 'You' || (Boolean(selfId) && senderId === selfId)
  const ordered = [...(rows ?? [])]
    .filter(Boolean)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))

  const lastRead = lastReadMessageId ?? null
  const index = lastRead ? ordered.findIndex((row) => row.message_id === lastRead) : -1
  // No read state yet: everything is unread. A read marker that no longer
  // exists (deleted/expired) is treated as read to avoid floods.
  const start = lastRead ? (index >= 0 ? index + 1 : ordered.length) : 0

  const unreadRows = ordered
    .slice(start)
    .filter((row) => row.deleted_at == null && !isSelf(row.sender_id))
  const mention = Boolean(selfId) && unreadRows.some((row) =>
    parseMentions(row.mentions).some((item) => item.user_id === selfId)
  )

  const lastLive = [...ordered].reverse().find((row) => row.deleted_at == null)
  const preview = lastLive
    ? previewForMessage(lastLive, attachmentsByMessage.get(lastLive.message_id) ?? []).slice(0, previewLimit)
    : ''

  return { unread: unreadRows.length, mention, preview }
}
