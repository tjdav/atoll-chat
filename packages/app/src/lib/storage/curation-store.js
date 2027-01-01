/**
 * Read access for curation surfaces (media, documents, links).
 *
 * Presents the legacy key/value table API on top of the SQLite repositories
 * when a platform driver is available, and falls back to the legacy handle
 * otherwise (Node tests, environments without a backend).
 */

const parseVariants = (raw) => {
  if (!raw) return []
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

export const toAttachmentMeta = (row) => ({
  id: row.attachment_id,
  serverAttachmentId: row.file_id,
  thumbnailFileId: row.thumbnail_file_id,
  thumbnailSize: row.thumbnail_size,
  thumbnailPaddedSize: row.thumbnail_padded_size,
  thumbnailKey: row.thumbnail_key ? new TextDecoder().decode(row.thumbnail_key) : null,
  thumbnailMimeType: row.thumbnail_mime_type ?? null,
  thumbnailData: row.thumbnail_data ?? null,
  name: row.file_name,
  mimeType: row.content_type,
  size: row.file_size,
  duration: row.duration_seconds ?? null,
  paddedSize: row.padded_size,
  originalPlaintextSize: row.file_size,
  encryptedSize: row.padded_size + 56 + 16 * Math.ceil(row.padded_size / 16384),
  inputKey: row.encryption_key ? new TextDecoder().decode(row.encryption_key) : null,
  encrypted: true,
  roomId: row.room_id,
  messageId: row.message_id || null,
  variants: parseVariants(row.variants),
  videoPreset: row.video_preset ?? null,
  videoCodec: row.video_codec ?? null,
  audioCodec: row.audio_codec ?? null,
  createdAt: row.created_at ?? row.downloaded_at ?? 0
})

export const toAttachmentRow = (meta) => ({
  attachment_id: meta.id,
  message_id: meta.messageId ?? null,
  room_id: meta.roomId ?? '',
  file_id: meta.serverAttachmentId ?? meta.id,
  thumbnail_file_id: meta.thumbnailFileId ?? null,
  file_size: meta.size ?? 0,
  duration_seconds: meta.duration ?? null,
  padded_size: meta.paddedSize ?? meta.size ?? 0,
  content_type: meta.mimeType ?? 'application/octet-stream',
  file_name: meta.name ?? null,
  encryption_key: meta.inputKey ? new TextEncoder().encode(meta.inputKey) : null,
  encryption_salt: null,
  thumbnail_size: meta.thumbnailSize ?? null,
  thumbnail_padded_size: meta.thumbnailPaddedSize ?? null,
  thumbnail_key: meta.thumbnailKey ? new TextEncoder().encode(meta.thumbnailKey) : null,
  thumbnail_mime_type: meta.thumbnailMimeType ?? null,
  thumbnail_data: meta.thumbnailData ?? null,
  variants: Array.isArray(meta.variants) && meta.variants.length > 0
    ? JSON.stringify(meta.variants)
    : null,
  video_preset: meta.videoPreset ?? null,
  video_codec: meta.videoCodec ?? null,
  audio_codec: meta.audioCodec ?? null,
  created_at: meta.createdAt ?? meta.downloadedAt ?? null,
  downloaded_at: meta.downloadedAt ?? null
})

export const toMessageSummary = (row) => ({
  id: row.message_id,
  roomId: row.room_id,
  plaintext: row.plaintext ?? '',
  sender: row.sender_id,
  voice: Boolean(row.voice),
  createdAt: row.created_at
})

/**
 * @param {{ legacy: object | null, sqlite: object | null }} backends
 */
export function createCurationStore({ legacy, sqlite }) {
  if (!sqlite) return legacy

  const attachments = sqlite.repos.attachments
  const messages = sqlite.repos.messages

  return {
    async getAll(table = 'attachments') {
      if (table === 'attachments') return (await attachments.all()).map(toAttachmentMeta)
      if (table === 'messages') return (await messages.all()).map(toMessageSummary)
      return legacy?.getAll?.(table) ?? []
    },
    async get(table, key) {
      if (table === 'attachments') {
        const row = await attachments.get(key)
        return row ? toAttachmentMeta(row) : null
      }
      if (table === 'messages') {
        const row = await messages.get(key)
        return row ? toMessageSummary(row) : null
      }
      return legacy?.get?.(table, key) ?? null
    },
    async put(table, key, value) {
      if (table === 'attachments') {
        await attachments.upsert(toAttachmentRow({ ...value, id: value.id ?? key }))
      } else if (legacy?.put) {
        await legacy.put(table, key, value)
      }
    },
    async delete(table, key) {
      if (table === 'attachments') await attachments.remove(key)
      else if (legacy?.delete) await legacy.delete(table, key)
    },
    async clear(table = 'attachments') {
      if (table === 'attachments') await attachments.clear()
      else if (legacy?.clear) await legacy.clear(table)
    }
  }
}
