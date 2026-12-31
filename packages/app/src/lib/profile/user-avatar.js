import { blobCache } from '../blob-cache.js'
import { buildUploadForm, bytesToBase64Url, decryptAttachment, encryptAttachment } from '../c2sp.js'
import { ROOM_AVATAR_LIMITS, validateAvatarSource } from '../chat/room-avatar.js'
import { fileNameForMime } from '../media/presets.js'
import { USER_AVATAR_PURPOSE } from './avatar-meta.js'

/** User avatars reuse the room avatar limits and processing profile. */
export const USER_AVATAR_LIMITS = ROOM_AVATAR_LIMITS
export { USER_AVATAR_PURPOSE } from './avatar-meta.js'
export const USER_PROFILE_SCHEMA_VERSION = 1
export const validateUserAvatarSource = validateAvatarSource

export function encodeUserProfile({ avatarMeta = null } = {}) {
  return JSON.stringify({
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    avatar_meta: avatarMeta
  })
}

export function decodeUserProfile(raw) {
  if (!raw || typeof raw !== 'string') return { avatarMeta: null }
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object') return { avatarMeta: null }
    const meta = value.avatar_meta
    return { avatarMeta: meta && typeof meta === 'object' ? meta : null }
  } catch {
    return { avatarMeta: null }
  }
}

export async function encodeUserAvatar(squareBlob, { processAttachment, signal } = {}) {
  const process = processAttachment ?? (await import('../media/pipeline.js')).processAttachment
  return process(squareBlob, {
    preset: {
      image: {
        maxDimension: USER_AVATAR_LIMITS.size,
        quality: USER_AVATAR_LIMITS.quality
      }
    },
    stripMetadata: true,
    signal
  })
}

export async function uploadUserAvatar(squareBlob, { token, processAttachment, signal, buckets } = {}) {
  if (!token) {
    const error = new Error('Not authenticated')
    error.status = 401
    throw error
  }
  const processed = await encodeUserAvatar(squareBlob, { processAttachment, signal })
  const bytes = new Uint8Array(await processed.blob.arrayBuffer())
  const encrypted = await encryptAttachment(bytes, {
    purpose: USER_AVATAR_PURPOSE,
    roomId: '',
    ...(Array.isArray(buckets) ? { buckets } : {})
  })
  const name = fileNameForMime('avatar', processed.mimeType)
  const form = buildUploadForm(encrypted, { name, type: processed.mimeType })
  const response = await fetch('/api/v1/users/me/avatar', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
    signal
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(body.message || body.error || `Avatar upload failed (${response.status})`)
    error.status = response.status
    error.code = body.error
    throw error
  }
  const id = body.id ?? encrypted.fileId
  if (!id) throw new Error('Avatar upload did not return an attachment id')

  const encryptedSize = Number(body.encrypted_size) || encrypted.encryptedSize
  const paddedSize = Number(body.padded_size) || encrypted.paddedSize
  const meta = {
    id,
    serverAttachmentId: id,
    name,
    mimeType: processed.mimeType,
    size: bytes.byteLength,
    paddedSize,
    encryptedSize,
    originalPlaintextSize: encrypted.originalPlaintextSize,
    width: processed.width,
    height: processed.height,
    quality: processed.quality,
    inputKey: bytesToBase64Url(encrypted.inputKey),
    purpose: USER_AVATAR_PURPOSE,
    roomId: ''
  }
  blobCache.put(id, bytes, meta.mimeType)
  return meta
}

export async function deleteUserAvatar({ token, signal } = {}) {
  if (!token) {
    const error = new Error('Not authenticated')
    error.status = 401
    throw error
  }
  const response = await fetch('/api/v1/users/me/avatar', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
    signal
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const error = new Error(body.message || body.error || `Avatar removal failed (${response.status})`)
    error.status = response.status
    error.code = body.error
    throw error
  }
  return true
}

export async function loadUserAvatar(meta, { token, signal } = {}) {
  const id = meta?.serverAttachmentId ?? meta?.id
  if (!id) return ''
  if (blobCache.get(id)) return blobCache.url(id)
  if (!token || !meta?.inputKey) return ''
  const response = await fetch(`/api/v1/attachments/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal
  })
  if (!response.ok) return ''
  const ciphertext = new Uint8Array(await response.arrayBuffer())
  const bytes = await decryptAttachment(ciphertext, {
    inputKey: meta.inputKey,
    originalPlaintextSize: meta.originalPlaintextSize,
    purpose: meta.purpose ?? USER_AVATAR_PURPOSE,
    roomId: meta.roomId ?? ''
  })
  blobCache.put(id, bytes, meta.mimeType || 'image/avif')
  return blobCache.url(id)
}
