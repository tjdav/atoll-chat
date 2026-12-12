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

/** Wraps text + attachment manifests + mention spans, or returns the text untouched. */
export function encodeMessage(text, attachments = [], mentions = []) {
  const manifests = (attachments ?? []).map(pick).filter((manifest) => manifest.id)
  const spans = normalizeMentions(text ?? '', mentions)
  if (manifests.length === 0 && spans.length === 0) return text
  return `${ENVELOPE_PREFIX}${JSON.stringify({ text: text ?? '', attachments: manifests, mentions: spans })}`
}

/**
 * Splits a decrypted payload.
 *
 * @param {string} plaintext
 * @returns {{ text: string, attachments: object[], mentions: object[], wrapped: boolean }}
 */
export function decodeMessage(plaintext) {
  if (typeof plaintext !== 'string' || !plaintext.startsWith(ENVELOPE_PREFIX)) {
    return { text: plaintext ?? '', attachments: [], mentions: [], wrapped: false }
  }
  try {
    const parsed = JSON.parse(plaintext.slice(ENVELOPE_PREFIX.length))
    const text = typeof parsed.text === 'string' ? parsed.text : ''
    return {
      text,
      attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
      mentions: normalizeMentions(text, parsed.mentions),
      wrapped: true
    }
  } catch {
    return { text: plaintext, attachments: [], mentions: [], wrapped: false }
  }
}

export const isEnvelope = (plaintext) =>
  typeof plaintext === 'string' && plaintext.startsWith(ENVELOPE_PREFIX)
