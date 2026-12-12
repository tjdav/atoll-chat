import { normalizeMentions } from './mentions.js'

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
  'thumbnailKey'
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
 * Wraps text + attachment manifests + mention spans + voice metadata + link
 * preview + expiry timestamp, or returns the text untouched.
 */
export function encodeMessage (text, attachments = [], mentions = [], voice = null, linkPreview = null, expiresAt = null) {
  const manifests = (attachments ?? []).map(pick).filter((manifest) => manifest.id)
  const spans = normalizeMentions(text ?? '', mentions)
  const voiceMeta = normalizeVoice(voice)
  const preview = normalizeLinkPreview(linkPreview)
  const expiry = Number(expiresAt) > 0 ? Math.round(Number(expiresAt)) : null
  if (manifests.length === 0 && spans.length === 0 && !voiceMeta && !preview && !expiry) return text
  return `${ENVELOPE_PREFIX}${JSON.stringify({
    text: text ?? '',
    attachments: manifests,
    mentions: spans,
    ...(voiceMeta ? { voice: voiceMeta } : {}),
    ...(preview ? { link_preview: preview } : {}),
    ...(expiry ? { expires_at: expiry } : {})
  })}`
}

/**
 * Splits a decrypted payload.
 *
 * @param {string} plaintext
 * @returns {{ text: string, attachments: object[], mentions: object[], voice: object | null,
 *   linkPreview: object | null, expiresAt: number | null, wrapped: boolean }}
 */
export function decodeMessage(plaintext) {
  if (typeof plaintext !== 'string' || !plaintext.startsWith(ENVELOPE_PREFIX)) {
    return { text: plaintext ?? '', attachments: [], mentions: [], voice: null, linkPreview: null, expiresAt: null, wrapped: false }
  }
  try {
    const parsed = JSON.parse(plaintext.slice(ENVELOPE_PREFIX.length))
    const text = typeof parsed.text === 'string' ? parsed.text : ''
    return {
      text,
      attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
      mentions: normalizeMentions(text, parsed.mentions),
      voice: normalizeVoice(parsed.voice),
      linkPreview: normalizeLinkPreview(parsed.link_preview),
      expiresAt: Number(parsed.expires_at) > 0 ? Number(parsed.expires_at) : null,
      wrapped: true
    }
  } catch {
    return { text: plaintext, attachments: [], mentions: [], voice: null, linkPreview: null, expiresAt: null, wrapped: false }
  }
}

export const isEnvelope = (plaintext) =>
  typeof plaintext === 'string' && plaintext.startsWith(ENVELOPE_PREFIX)
