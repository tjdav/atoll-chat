/**
 * Versioned message envelope (client spec §6.16, V2-81).
 *
 * Attachment manifests travel inside the MLS plaintext so recipients learn the
 * file id, key and sizes. Plain text messages keep their original form; only
 * messages with attachments are wrapped.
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

/** Wraps text + attachment manifests, or returns the text untouched. */
export function encodeMessage(text, attachments = []) {
  const manifests = (attachments ?? []).map(pick).filter((manifest) => manifest.id)
  if (manifests.length === 0) return text
  return `${ENVELOPE_PREFIX}${JSON.stringify({ text: text ?? '', attachments: manifests })}`
}

/**
 * Splits a decrypted payload.
 *
 * @param {string} plaintext
 * @returns {{ text: string, attachments: object[], wrapped: boolean }}
 */
export function decodeMessage(plaintext) {
  if (typeof plaintext !== 'string' || !plaintext.startsWith(ENVELOPE_PREFIX)) {
    return { text: plaintext ?? '', attachments: [], wrapped: false }
  }
  try {
    const parsed = JSON.parse(plaintext.slice(ENVELOPE_PREFIX.length))
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
      wrapped: true
    }
  } catch {
    return { text: plaintext, attachments: [], wrapped: false }
  }
}

export const isEnvelope = (plaintext) =>
  typeof plaintext === 'string' && plaintext.startsWith(ENVELOPE_PREFIX)
