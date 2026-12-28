import { normalizeMentions } from './mentions.js'
import { normalizeUserAvatarMeta } from '../profile/avatar-meta.js'

/**
 * Versioned message envelope (client spec §6.16, V2-81/V2-115).
 *
 * Attachment manifests and mention spans travel inside the MLS plaintext so
 * recipients learn the file id, key, sizes and who was mentioned. Plain text
 * messages keep their original form; only messages with attachments or
 * mentions are wrapped.
 */

export const ENVELOPE_PREFIX = '\u0000atoll:1:'

const MANIFEST_FIELDS = Object.freeze([
  'id',
  'serverAttachmentId',
  'name',
  'mimeType',
  'size',
  'paddedSize',
  'inputKey',
  'encrypted',
  'thumbnailFileId',
  'thumbnailSize',
  'thumbnailPaddedSize',
  'thumbnailKey',
  'thumbnailMimeType'
])

const pick = (attachment) => {
  const manifest = {}
  for (const field of MANIFEST_FIELDS) {
    if (attachment?.[field] !== undefined && attachment?.[field] !== null) manifest[field] = attachment[field]
  }
  return manifest
}

/**
 * Normalizes voice metadata: a positive duration and a bounded peak series.
 *
 * @returns {{ durationMs: number, peaks: number[] } | null}
 */
export function normalizeVoice (voice) {
  const durationMs = Number(voice?.durationMs)
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null
  const peaks = Array.isArray(voice?.peaks)
    ? voice.peaks.map(Number).filter((value) => Number.isFinite(value)).slice(0, 200).map((value) => Math.min(1, Math.max(0, value)))
    : []
  return { durationMs: Math.round(durationMs), peaks }
}

/**
 * Normalizes a link-preview card: strings only, bounded lengths, http(s) URLs.
 *
 * @returns {{ url: string, title: string, description: string, image: string, site_name: string, fallback: boolean } | null}
 */
export function normalizeLinkPreview (preview) {
  const url = String(preview?.url ?? '').trim()
  if (!/^https?:\/\//i.test(url)) return null
  const text = (value, max) => String(value ?? '').slice(0, max)
  const image = String(preview?.image ?? '')
  return {
    url: text(url, 2048),
    title: text(preview?.title, 300),
    description: text(preview?.description, 500),
    image: /^https?:\/\//i.test(image) ? text(image, 2048) : '',
    site_name: text(preview?.site_name, 200),
    fallback: Boolean(preview?.fallback)
  }
}

/**
 * Normalizes the sender's display name carried inside the envelope. Peer
 * names are end-to-end encrypted by design: the server never sees them, so
 * this is the only way a recipient can learn who sent a message.
 *
 * @returns {string | null}
 */
export function normalizeSenderName (name) {
  const value = String(name ?? '').trim().replace(/\s+/g, ' ')
  return value ? value.slice(0, 100) : null
}

/** Normalizes a bundled-sticker reference. */
export function normalizeSticker (sticker) {
  const packId = String(sticker?.pack_id ?? sticker?.packId ?? '').trim()
  const stickerId = String(sticker?.sticker_id ?? sticker?.stickerId ?? '').trim()
  if (!packId || !stickerId) return null
  return { pack_id: packId.slice(0, 100), sticker_id: stickerId.slice(0, 100) }
}

/**
 * Wraps text plus optional rich fields (attachments, mentions, voice, link
 * preview, expiry, sticker), or returns the text untouched.
 *
 * @param {string} text
 * @param {{ attachments?: object[], mentions?: object[], voice?: object | null,
 *   linkPreview?: object | null, expiresAt?: number | null, sticker?: object | null,
 *   senderName?: string | null }} [options]
 */
export function encodeMessage (text, options = {}) {
  const {
    attachments = [],
    mentions = [],
    voice = null,
    linkPreview = null,
    expiresAt = null,
    sticker = null,
    senderName = null,
    senderAvatar,
    profileUpdate = false
  } = options ?? {}
  const manifests = (attachments ?? []).map(pick).filter((manifest) => manifest.id)
  const spans = normalizeMentions(text ?? '', mentions)
  const voiceMeta = normalizeVoice(voice)
  const preview = normalizeLinkPreview(linkPreview)
  const expiry = Number(expiresAt) > 0 ? Math.round(Number(expiresAt)) : null
  const stickerRef = normalizeSticker(sticker)
  const sender = normalizeSenderName(senderName)
  const hasSenderAvatar = senderAvatar !== undefined
  const avatar = hasSenderAvatar ? normalizeUserAvatarMeta(senderAvatar) : undefined
  if (
    manifests.length === 0 &&
    spans.length === 0 &&
    !voiceMeta &&
    !preview &&
    !expiry &&
    !stickerRef &&
    !sender &&
    !hasSenderAvatar &&
    !profileUpdate
  ) return text
  return `${ENVELOPE_PREFIX}${JSON.stringify({
    text: text ?? '',
    attachments: manifests,
    mentions: spans,
    ...(voiceMeta ? { voice: voiceMeta } : {}),
    ...(preview ? { link_preview: preview } : {}),
    ...(expiry ? { expires_at: expiry } : {}),
    ...(stickerRef ? { sticker: stickerRef } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(hasSenderAvatar ? { sender_avatar: avatar } : {}),
    ...(profileUpdate ? { profile_update: true } : {})
  })}`
}

/**
 * Splits a decrypted payload.
 *
 * @param {string} plaintext
 * @returns {{ text: string, attachments: object[], mentions: object[], voice: object | null,
 *   linkPreview: object | null, expiresAt: number | null, sticker: object | null,
 *   senderName: string | null, wrapped: boolean }}
 */
export function decodeMessage(plaintext) {
  if (typeof plaintext !== 'string' || !plaintext.startsWith(ENVELOPE_PREFIX)) {
    return {
      text: plaintext ?? '',
      attachments: [],
      mentions: [],
      voice: null,
      linkPreview: null,
      expiresAt: null,
      sticker: null,
      senderName: null,
      senderAvatar: undefined,
      profileUpdate: false,
      wrapped: false
    }
  }
  try {
    const parsed = JSON.parse(plaintext.slice(ENVELOPE_PREFIX.length))
    const text = typeof parsed.text === 'string' ? parsed.text : ''
    const hasSenderAvatar = Object.prototype.hasOwnProperty.call(parsed, 'sender_avatar')
    return {
      text,
      attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
      mentions: normalizeMentions(text, parsed.mentions),
      voice: normalizeVoice(parsed.voice),
      linkPreview: normalizeLinkPreview(parsed.link_preview),
      expiresAt: Number(parsed.expires_at) > 0 ? Number(parsed.expires_at) : null,
      sticker: normalizeSticker(parsed.sticker),
      senderName: normalizeSenderName(parsed.sender_name),
      senderAvatar: hasSenderAvatar ? normalizeUserAvatarMeta(parsed.sender_avatar) : undefined,
      profileUpdate: parsed.profile_update === true,
      wrapped: true
    }
  } catch {
    return {
      text: plaintext,
      attachments: [],
      mentions: [],
      voice: null,
      linkPreview: null,
      expiresAt: null,
      sticker: null,
      senderName: null,
      senderAvatar: undefined,
      profileUpdate: false,
      wrapped: false
    }
  }
}

export const isEnvelope = (plaintext) =>
  typeof plaintext === 'string' && plaintext.startsWith(ENVELOPE_PREFIX)
