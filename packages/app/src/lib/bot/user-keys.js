/**
 * Client user encryption-key lifecycle for bot DMs, command results and
 * operator queue payloads. The private key lives only in OS/web secure storage;
 * the server stores the public key on the user's encryption-key endpoint.
 */
import { b64uToBytes, bytesToB64u, generateUserKeyPair, publicKeyForSecret } from './crypto.js'

const STORAGE_PREFIX = 'bot.user-encryption-key:'

export function userKeyStorageId (userId) {
  if (!userId) throw new Error('userId required')
  return `${STORAGE_PREFIX}${userId}`
}

export function decodeStoredSecret (raw) {
  if (raw === null || raw === undefined || raw === '') return null
  let text = raw
  if (typeof raw === 'object' && raw !== null) text = raw.secretKey ?? raw.secret_key ?? raw.key
  if (typeof text !== 'string') return null
  const secret = b64uToBytes(text.trim())
  return secret.length === 32 ? secret : null
}

async function readServerKey (api) {
  try {
    return await api.getUserEncryptionKey()
  } catch (err) {
    if (err?.status === 404) return null
    throw err
  }
}

export async function ensureUserEncryptionKey ({ api, secureStorage, userId, rotate = false } = {}) {
  if (!api || !secureStorage || !userId) throw new Error('api, secureStorage and userId required')
  const storageId = userKeyStorageId(userId)
  const raw = await secureStorage.get(storageId)
  const existing = decodeStoredSecret(raw)
  const server = await readServerKey(api)

  if (existing) {
    const publicKey = publicKeyForSecret(existing)
    if (!server) {
      await api.setUserEncryptionKey(publicKey)
      return { secretKey: existing, publicKey, registered: true, rotated: false }
    }
    if (server.encryption_pubkey === publicKey) {
      return { secretKey: existing, publicKey, registered: false, rotated: false }
    }
    if (!rotate) {
      const err = new Error('user_encryption_key_mismatch')
      err.code = 'user_encryption_key_mismatch'
      throw err
    }
  }

  const pair = generateUserKeyPair()
  await api.setUserEncryptionKey(pair.publicKey)
  await secureStorage.set(storageId, bytesToB64u(pair.secretKey))
  return {
    secretKey: pair.secretKey,
    publicKey: pair.publicKey,
    registered: true,
    rotated: Boolean(server || existing)
  }
}

export async function clearUserEncryptionKey ({ secureStorage, userId } = {}) {
  if (!secureStorage || !userId) return false
  await secureStorage.delete(userKeyStorageId(userId))
  return true
}
