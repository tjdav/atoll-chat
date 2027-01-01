/**
 * Service-worker side of notification-preview-v1 decryption and display.
 *
 * Keys and preferences live in the origin's encrypted IndexedDB secure store;
 * decrypted content is produced in memory for the notification only.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PREVIEW_INFO = 'atoll-notification-preview-v1'
const PREVIEW_VERSION = 2

const LABELS = Object.freeze({
  en: Object.freeze({
    app_name: 'Atoll Chat',
    new_message: 'New message',
    sent_photo: 'Sent a photo',
    sent_video: 'Sent a video',
    sent_voice: 'Sent a voice message',
    sent_attachment: 'Sent an attachment',
    incoming_voice: 'Incoming voice call',
    incoming_video: 'Incoming video call'
  }),
  fr: Object.freeze({
    app_name: 'Atoll Chat',
    new_message: 'Nouveau message',
    sent_photo: 'Photo envoyée',
    sent_video: 'Vidéo envoyée',
    sent_voice: 'Message vocal envoyé',
    sent_attachment: 'Pièce jointe envoyée',
    incoming_voice: 'Appel vocal entrant',
    incoming_video: 'Appel vidéo entrant'
  })
})

export function normalizePreviewLocale(locale) {
  return String(locale ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en'
}

export function previewLabel(locale, key) {
  const catalog = LABELS[normalizePreviewLocale(locale)]
  return catalog[key] ?? LABELS.en[key] ?? key
}

function base64UrlToBytes(value) {
  const base64 = String(value ?? '').replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(
    atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)),
    (char) => char.charCodeAt(0)
  )
}

async function deriveKey({ privateKey, publicKey }) {
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256)
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode(PREVIEW_INFO)
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  )
}

function previewAad({ kind, subscriptionId, targetId, roomId, mode = '' }) {
  return encoder.encode(
    `atoll-notification-preview-v1|${kind}|${subscriptionId}|${targetId}|${roomId}|${mode ?? ''}`
  )
}

function reportPreviewDiagnostic(options, reason) {
  try {
    options?.onDiagnostic?.(reason)
  } catch {}
}

/**
 * Decrypts a preview envelope with a stored private JWK. Returns null on any
 * mismatch or cryptographic failure so callers fail closed to generic text.
 * Optional diagnostics report only a non-sensitive failure category.
 */
export async function decryptNotificationPreview(privateJwk, envelopeJson, context, options = {}) {
  if (!privateJwk) {
    reportPreviewDiagnostic(options, 'missing-key')
    return null
  }
  if (!envelopeJson) {
    reportPreviewDiagnostic(options, 'missing-envelope')
    return null
  }
  let envelope
  try {
    envelope = typeof envelopeJson === 'string' ? JSON.parse(envelopeJson) : envelopeJson
  } catch {
    reportPreviewDiagnostic(options, 'malformed-envelope')
    return null
  }
  if (envelope?.v !== PREVIEW_VERSION) {
    reportPreviewDiagnostic(options, 'unsupported-envelope')
    return null
  }
  const kind = context.kind
  if (envelope.kind && envelope.kind !== kind) {
    reportPreviewDiagnostic(options, 'kind-mismatch')
    return null
  }
  let privateKey
  try {
    privateKey = await crypto.subtle.importKey(
      'jwk',
      privateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    )
  } catch {
    reportPreviewDiagnostic(options, 'invalid-key')
    return null
  }
  let ephemeralKey
  try {
    ephemeralKey = await crypto.subtle.importKey(
      'spki',
      base64UrlToBytes(envelope.epk),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    )
  } catch {
    reportPreviewDiagnostic(options, 'malformed-envelope')
    return null
  }
  let key
  try {
    key = await deriveKey({ privateKey, publicKey: ephemeralKey })
  } catch {
    reportPreviewDiagnostic(options, 'key-agreement-failed')
    return null
  }
  let plaintext
  try {
    plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(envelope.iv),
        additionalData: previewAad(context),
        tagLength: 128
      },
      key,
      base64UrlToBytes(envelope.ct)
    )
  } catch {
    reportPreviewDiagnostic(options, 'decrypt-failed')
    return null
  }
  try {
    return JSON.parse(decoder.decode(plaintext).trim())
  } catch {
    reportPreviewDiagnostic(options, 'malformed-payload')
    return null
  }
}

export function previewIsFresh(preview, now = Date.now()) {
  const expiresAt = typeof preview?.expiresAt === 'string' ? preview.expiresAt : ''
  if (!expiresAt) return false
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) && parsed > now
}

function messageSnippet(locale, preview) {
  const kind = typeof preview?.previewKind === 'string' ? preview.previewKind : 'generic'
  const labels = {
    photo: 'sent_photo',
    video: 'sent_video',
    voice: 'sent_voice',
    attachment: 'sent_attachment'
  }
  if (kind === 'text') {
    const text = String(preview?.text ?? '').trim()
    return text || previewLabel(locale, 'new_message')
  }
  return previewLabel(locale, labels[kind] ?? 'new_message')
}

function clean(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

export function formatMessagePreview(preview, locale = 'en') {
  const genericTitle = previewLabel(locale, 'app_name')
  const genericBody = previewLabel(locale, 'new_message')
  const sender = clean(preview?.senderName)
  const room = clean(preview?.roomName)
  if (!sender && !room) return { title: genericTitle, body: genericBody, applied: false }
  if (!sender) return { title: room, body: genericBody, applied: true }
  const snippet = messageSnippet(locale, preview)
  const direct = preview?.direct === true
  return {
    title: sender,
    body: room && !direct ? `${room}: ${snippet}` : snippet,
    applied: true
  }
}

export function formatCallPreview(preview, { mode = 'voice', locale = 'en' } = {}) {
  const typeLabel = previewLabel(locale, mode === 'video' ? 'incoming_video' : 'incoming_voice')
  const caller = clean(preview?.callerName)
  const room = clean(preview?.roomName)
  if (!caller && !room) {
    return { title: previewLabel(locale, 'app_name'), body: typeLabel, applied: false }
  }
  return {
    title: caller || previewLabel(locale, 'app_name'),
    body: room && room !== typeLabel ? `${room} · ${typeLabel}` : typeLabel,
    applied: true
  }
}

export function fallbackNotificationCopy(kind, { mode = 'voice', locale = 'en' } = {}) {
  if (kind === 'call') {
    return {
      title: previewLabel(locale, 'app_name'),
      body: previewLabel(locale, mode === 'video' ? 'incoming_video' : 'incoming_voice')
    }
  }
  return {
    title: previewLabel(locale, 'app_name'),
    body: previewLabel(locale, 'new_message')
  }
}
