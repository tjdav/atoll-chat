/**
 * Service-worker side of secure storage.
 * Reads and decrypts the session token from the app's encrypted IndexedDB
 * store (`atoll-secure`) so "mark as read" works while the app is closed.
 */

const DB_NAME = 'atoll-secure'
const SECRETS = 'secrets'
const KEYS = 'keys'
const DEVICE_KEY = 'device-key'

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(SECRETS)) db.createObjectStore(SECRETS)
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function read(store, key) {
  return openDatabase().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readonly')
    const request = transaction.objectStore(store).get(key)
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error)
  }))
}

const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

export async function readSecret(key) {
  try {
    const [record, deviceKey] = await Promise.all([read(SECRETS, key), read(KEYS, DEVICE_KEY)])
    if (!record || !deviceKey) return null
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(record.iv) },
      deviceKey,
      fromBase64(record.ct)
    )
    return new TextDecoder().decode(plaintext)
  } catch {
    return null
  }
}

export async function readSessionToken() {
  return readSecret('session_token')
}
