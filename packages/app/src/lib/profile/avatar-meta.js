/**
 * Shared user-avatar manifest normalization.
 *
 * The same bounded manifest travels in encrypted message envelopes and is
 * cached locally for peers, so only fields required to download and decrypt
 * the avatar attachment are kept.
 */

export const USER_AVATAR_PURPOSE = 'user-avatar'
const MAX_INPUT_KEY_LENGTH = 256
const MAX_ATTACHMENT_ID_LENGTH = 128
const MAX_AVATAR_PLAINTEXT_BYTES = 64 * 1024 * 1024
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const MIME_RE = /^image\/[a-z0-9.+-]+$/i

/**
 * Returns a safe avatar manifest, or null when the value is absent/malformed.
 *
 * @param {unknown} value
 */
export function normalizeUserAvatarMeta(value) {
  if (!value || typeof value !== 'object') return null
  const rawId = value.serverAttachmentId ?? value.id
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  if (!id || id.length > MAX_ATTACHMENT_ID_LENGTH || !BASE64URL_RE.test(id)) return null
  const inputKey = typeof value.inputKey === 'string' ? value.inputKey.trim() : ''
  if (!inputKey || inputKey.length > MAX_INPUT_KEY_LENGTH || !BASE64URL_RE.test(inputKey)) return null
  const originalPlaintextSize = Number(value.originalPlaintextSize)
  if (!Number.isInteger(originalPlaintextSize) || originalPlaintextSize <= 0 || originalPlaintextSize > MAX_AVATAR_PLAINTEXT_BYTES) {
    return null
  }
  const mimeType = typeof value.mimeType === 'string' ? value.mimeType.trim() : ''
  if (!mimeType || mimeType.length > 100 || !MIME_RE.test(mimeType)) return null
  return {
    id,
    serverAttachmentId: id,
    inputKey,
    originalPlaintextSize,
    mimeType,
    purpose: USER_AVATAR_PURPOSE,
    roomId: ''
  }
}
