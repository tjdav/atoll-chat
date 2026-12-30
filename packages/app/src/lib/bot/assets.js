/**
 * Capsule asset crypto: per-asset AES-256-GCM content keys wrapped to the
 * room publisher key (room/session scope) or a user's X25519 key (user scope).
 */
import {
  BOT_INFO_EXTRA,
  b64uToBytes,
  bytesToB64u,
  openJson,
  sealJson
} from './crypto.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

export const ASSET_CONTENT_KEY_INFO = BOT_INFO_EXTRA.assetContentKey
export const ASSET_CIPHERTEXT_MIN_BYTES = 12 + 16

export function generateAssetContentKey () {
  return crypto.getRandomValues(new Uint8Array(32))
}

async function importAssetBlobKey (contentKey) {
  const key = typeof contentKey === 'string' ? b64uToBytes(contentKey) : contentKey
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error('invalid_asset_content_key')
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** Encrypts asset bytes with a random per-asset content key. */
export async function encryptCapsuleAssetBytes (bytes, options = {}) {
  const contentKey = options.contentKey
    ? (typeof options.contentKey === 'string' ? b64uToBytes(options.contentKey) : options.contentKey)
    : generateAssetContentKey()
  const nonce = options.nonce
    ? (typeof options.nonce === 'string' ? b64uToBytes(options.nonce) : options.nonce)
    : crypto.getRandomValues(new Uint8Array(12))
  const body = bytes instanceof Uint8Array
    ? bytes
    : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : enc.encode(String(bytes ?? '')))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    await importAssetBlobKey(contentKey),
    body
  ))
  const combined = new Uint8Array(nonce.length + ciphertext.length)
  combined.set(nonce, 0)
  combined.set(ciphertext, nonce.length)
  return {
    ciphertext: bytesToB64u(combined),
    contentKey: bytesToB64u(contentKey)
  }
}

/** Decrypts an asset ciphertext blob with its content key. */
export async function decryptCapsuleAssetBytes (ciphertext, contentKey) {
  const raw = typeof ciphertext === 'string' ? b64uToBytes(ciphertext) : new Uint8Array(ciphertext ?? [])
  if (raw.length < ASSET_CIPHERTEXT_MIN_BYTES) {
    throw Object.assign(new Error('invalid_asset_ciphertext'), { code: 'invalid_asset_ciphertext' })
  }
  const nonce = raw.slice(0, 12)
  const body = raw.slice(12)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    await importAssetBlobKey(contentKey),
    body
  )
  return new Uint8Array(plaintext)
}

/** Wraps an asset content key to a recipient X25519 public key. */
export async function wrapAssetContentKey (contentKey, recipientPublicKey, info = ASSET_CONTENT_KEY_INFO) {
  const key = typeof contentKey === 'string' ? contentKey : bytesToB64u(contentKey)
  const envelope = await sealJson({ contentKey: key }, recipientPublicKey, info)
  return bytesToB64u(enc.encode(JSON.stringify(envelope)))
}

/** Unwraps an asset content key with the matching recipient X25519 secret. */
export async function unwrapAssetContentKey (wrappedKey, recipientSecret, info = ASSET_CONTENT_KEY_INFO) {
  if (!wrappedKey) throw Object.assign(new Error('missing_asset_key_wrap'), { code: 'missing_asset_key_wrap' })
  let envelope = wrappedKey
  if (typeof wrappedKey === 'string') {
    try {
      envelope = JSON.parse(dec.decode(b64uToBytes(wrappedKey)))
    } catch {
      envelope = JSON.parse(wrappedKey)
    }
  }
  const opened = await openJson(envelope, recipientSecret, info)
  const key = b64uToBytes(opened?.contentKey ?? opened)
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw Object.assign(new Error('invalid_asset_content_key'), { code: 'invalid_asset_content_key' })
  }
  return key
}

/**
 * Resolves the content key and matching wrap for an asset.
 */
export async function resolveCapsuleAssetKey ({
  asset,
  roomId = null,
  userId = null,
  roomSecretForEpoch = null,
  userSecret = null
} = {}) {
  if (!asset || typeof asset !== 'object') {
    throw Object.assign(new Error('asset_required'), { code: 'asset_required' })
  }
  const wraps = Array.isArray(asset.keyWraps)
    ? asset.keyWraps
    : (Array.isArray(asset.key_wraps) ? asset.key_wraps : [])
  let contentKey = null
  let matchedWrap = null
  let lastError = null
  for (const wrap of wraps) {
    const kind = wrap?.recipientKind ?? wrap?.recipient_kind
    const wrappedKey = wrap?.wrappedKey ?? wrap?.wrapped_key
    if (!wrappedKey) continue
    try {
      if (kind === 'room-epoch') {
        const recipientId = wrap?.recipientId ?? wrap?.recipient_id
        if (roomId && recipientId && recipientId !== roomId) continue
        const epoch = Number(wrap?.epoch ?? 0)
        const secret = typeof roomSecretForEpoch === 'function'
          ? await roomSecretForEpoch(epoch)
          : null
        if (!secret) continue
        contentKey = await unwrapAssetContentKey(wrappedKey, secret)
      } else if (kind === 'user') {
        const recipientId = wrap?.recipientId ?? wrap?.recipient_id
        if (userId && recipientId && recipientId !== userId) continue
        if (!userSecret) continue
        contentKey = await unwrapAssetContentKey(wrappedKey, userSecret)
      } else {
        continue
      }
      if (contentKey?.length === 32) {
        matchedWrap = wrap
        break
      }
      contentKey = null
    } catch (err) {
      lastError = err
      contentKey = null
    }
  }
  if (!contentKey || !matchedWrap) {
    throw Object.assign(new Error(lastError?.message ?? 'asset_key_wrap_unavailable'), {
      code: 'asset_key_wrap_unavailable'
    })
  }
  return {
    contentKey,
    wrap: matchedWrap,
    kind: matchedWrap?.recipientKind ?? matchedWrap?.recipient_kind
  }
}

/**
 * Resolves the matching wrap for an asset and decrypts its ciphertext.
 * Accepts a per-epoch room secret resolver and/or a user secret.
 */
export async function decryptCapsuleAsset ({
  asset,
  roomId = null,
  userId = null,
  roomSecretForEpoch = null,
  userSecret = null
} = {}) {
  const { contentKey } = await resolveCapsuleAssetKey({
    asset,
    roomId,
    userId,
    roomSecretForEpoch,
    userSecret
  })
  const bytes = await decryptCapsuleAssetBytes(asset.ciphertext, contentKey)
  return {
    bytes,
    mimeType: asset.mimeType ?? asset.mime_type ?? null
  }
}
