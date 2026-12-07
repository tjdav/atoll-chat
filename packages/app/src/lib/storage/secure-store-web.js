/**
 * Web secure storage backend (client spec §2.11).
 *
 * Secrets are kept in IndexedDB, encrypted with AES-256-GCM using a
 * non-extractable device key that never leaves IndexedDB. The plaintext key
 * values are never written to Web Storage.
 */

const DB_NAME = 'atoll-secure'
const DB_VERSION = 1
const SECRETS = 'secrets'
const KEYS = 'keys'
const DEVICE_KEY = 'device-key'

const request = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

const transactionDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = () => reject(tx.error)
  tx.onabort = () => reject(tx.error)
})

const openDatabase = (factory) => new Promise((resolve, reject) => {
  const req = factory.open(DB_NAME, DB_VERSION)
  req.onupgradeneeded = () => {
    const db = req.result
    if (!db.objectStoreNames.contains(SECRETS)) db.createObjectStore(SECRETS)
    if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS)
  }
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

/**
 * Encrypts a secret value with the device key.
 *
 * @param {CryptoKey} key
 * @param {string} value
 * @param {SubtleCrypto} subtle
 */
export async function sealRecord(key, value, subtle = globalThis.crypto?.subtle) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(value)
  ))
  return { iv: toBase64(iv), ct: toBase64(ciphertext) }
}

/**
 * Decrypts a stored record.
 *
 * @param {CryptoKey} key
 * @param {{ iv: string, ct: string }} record
 * @param {SubtleCrypto} subtle
 */
export async function openRecord(key, record, subtle = globalThis.crypto?.subtle) {
  const plaintext = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(record.iv) },
    key,
    fromBase64(record.ct)
  )
  return new TextDecoder().decode(plaintext)
}

/**
 * Creates the IndexedDB-backed secure store. Falls back to an in-memory Map
 * when IndexedDB or SubtleCrypto is unavailable (tests, SSR).
 *
 * @param {{ indexedDB?: IDBFactory, subtle?: SubtleCrypto }} [options]
 */
export function createWebSecureStore(options = {}) {
  const factory = options.indexedDB ?? globalThis.indexedDB
  const subtle = options.subtle ?? globalThis.crypto?.subtle
  const memory = new Map()

  if (!factory || !subtle) {
    return {
      backend: 'memory',
      get: async (key) => memory.get(key) ?? null,
      set: async (key, value) => { memory.set(key, value) },
      delete: async (key) => { memory.delete(key) },
      clear: async () => { memory.clear() }
    }
  }

  let dbPromise = null
  const getDb = () => {
    dbPromise ??= openDatabase(factory)
    return dbPromise
  }

  const getDeviceKey = async () => {
    const db = await getDb()
    const read = db.transaction(KEYS, 'readonly')
    const existing = await request(read.objectStore(KEYS).get(DEVICE_KEY))
    if (existing) return existing

    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const write = db.transaction(KEYS, 'readwrite')
    write.objectStore(KEYS).put(key, DEVICE_KEY)
    await transactionDone(write)
    return key
  }

  return {
    backend: 'indexeddb',

    async get(key) {
      const db = await getDb()
      const tx = db.transaction(SECRETS, 'readonly')
      const record = await request(tx.objectStore(SECRETS).get(key))
      if (!record) return null
      return openRecord(await getDeviceKey(), record, subtle)
    },

    async set(key, value) {
      const record = await sealRecord(await getDeviceKey(), String(value), subtle)
      const db = await getDb()
      const tx = db.transaction(SECRETS, 'readwrite')
      tx.objectStore(SECRETS).put(record, key)
      await transactionDone(tx)
    },

    async delete(key) {
      const db = await getDb()
      const tx = db.transaction(SECRETS, 'readwrite')
      tx.objectStore(SECRETS).delete(key)
      await transactionDone(tx)
    },

    async clear() {
      const db = await getDb()
      const tx = db.transaction([SECRETS, KEYS], 'readwrite')
      tx.objectStore(SECRETS).clear()
      tx.objectStore(KEYS).clear()
      await transactionDone(tx)
    }
  }
}
