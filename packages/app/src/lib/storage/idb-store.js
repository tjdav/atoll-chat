export const STORAGE_TABLES = Object.freeze([
  'rooms',
  'messages',
  'local_messages',
  'attachments',
  'read_state',
  'preferences',
  'ext_storage',
  'outbox',
  'meta'
])

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes))
const fromB64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0))

async function sealValue(value, key) {
  if (!key) return value
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = encoder.encode(JSON.stringify(value))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext))
  return { __enc: 1, iv: toB64(iv), ct: toB64(ciphertext) }
}

async function openValue(stored, key) {
  if (!stored || typeof stored !== 'object' || stored.__enc !== 1) return stored
  if (!key) throw new Error('Encrypted storage record requires decryption key')
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(stored.iv) },
    key,
    fromB64(stored.ct)
  )
  return JSON.parse(decoder.decode(plaintext))
}

function createOpfsBlobStore(userId) {
  const memoryBlobs = new Map()

  const getBlobsDir = async (create = false) => {
    if (typeof globalThis.navigator?.storage?.getDirectory !== 'function') return null
    try {
      const root = await globalThis.navigator.storage.getDirectory()
      const userDir = await root.getDirectoryHandle(`atoll_${userId}`, { create })
      return await userDir.getDirectoryHandle('blobs', { create })
    } catch {
      return null
    }
  }

  return {
    async put(fileId, bytes) {
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
      const dir = await getBlobsDir(true)
      if (dir) {
        const handle = await dir.getFileHandle(fileId, { create: true })
        const writable = await handle.createWritable()
        await writable.write(data)
        await writable.close()
        return
      }
      memoryBlobs.set(fileId, data)
    },

    async get(fileId) {
      const dir = await getBlobsDir(false)
      if (dir) {
        try {
          const handle = await dir.getFileHandle(fileId)
          const file = await handle.getFile()
          return new Uint8Array(await file.arrayBuffer())
        } catch {
          return null
        }
      }
      return memoryBlobs.get(fileId) ?? null
    },

    async delete(fileId) {
      const dir = await getBlobsDir(false)
      if (dir) {
        try { await dir.removeEntry(fileId) } catch {}
        return
      }
      memoryBlobs.delete(fileId)
    },

    async clear() {
      memoryBlobs.clear()
      if (typeof globalThis.navigator?.storage?.getDirectory === 'function') {
        try {
          const root = await globalThis.navigator.storage.getDirectory()
          await root.removeEntry(`atoll_${userId}`, { recursive: true })
        } catch {}
      }
    }
  }
}

function openIdbNative(dbName) {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(dbName, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      for (const name of STORAGE_TABLES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name)
        }
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/**
 * Opens (or creates) a per-user storage handle backed by IndexedDB + OPFS in browsers
 * with a clean in-memory fallback in non-DOM test environments.
 *
 * @param {string} userId
 * @param {{ encryptionKey?: CryptoKey | null }} [options]
 */
export function createUserDatabase(userId, options = {}) {
  const dbName = `atoll_${userId}`
  const encryptionKey = options.encryptionKey ?? null
  const tables = {}
  for (const name of STORAGE_TABLES) {
    tables[name] = new Map()
  }

  let idbPromise = null
  const getIdb = () => {
    if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null)
    if (!idbPromise) idbPromise = openIdbNative(dbName)
    return idbPromise
  }

  const blobs = createOpfsBlobStore(userId)

  const assertTable = (table) => {
    if (!STORAGE_TABLES.includes(table)) {
      throw new Error(`Unknown storage table '${table}'`)
    }
  }

  return {
    userId,
    dbName,
    tables,
    blobs,

    async get(table, key) {
      assertTable(table)
      const idb = await getIdb()
      if (idb) {
        const tx = idb.transaction(table, 'readonly')
        const raw = await idbReq(tx.objectStore(table).get(key))
        return raw === undefined ? null : openValue(raw, encryptionKey)
      }
      const raw = tables[table].get(key)
      return raw === undefined ? null : openValue(raw, encryptionKey)
    },

    async put(table, key, value) {
      assertTable(table)
      const sealed = await sealValue(value, encryptionKey)
      tables[table].set(key, sealed)
      const idb = await getIdb()
      if (idb) {
        const tx = idb.transaction(table, 'readwrite')
        await idbReq(tx.objectStore(table).put(sealed, key))
      }
    },

    async delete(table, key) {
      assertTable(table)
      tables[table].delete(key)
      const idb = await getIdb()
      if (idb) {
        const tx = idb.transaction(table, 'readwrite')
        await idbReq(tx.objectStore(table).delete(key))
      }
    },

    async getAll(table) {
      assertTable(table)
      const idb = await getIdb()
      if (idb) {
        const tx = idb.transaction(table, 'readonly')
        const rows = await idbReq(tx.objectStore(table).getAll())
        return Promise.all(rows.map((r) => openValue(r, encryptionKey)))
      }
      const rows = Array.from(tables[table].values())
      return Promise.all(rows.map((r) => openValue(r, encryptionKey)))
    },

    async clear(table) {
      assertTable(table)
      tables[table].clear()
      const idb = await getIdb()
      if (idb) {
        const tx = idb.transaction(table, 'readwrite')
        await idbReq(tx.objectStore(table).clear())
      }
    },

    async close() {
      if (idbPromise) {
        const idb = await idbPromise.catch(() => null)
        idb?.close?.()
        idbPromise = null
      }
    },

    async destroy() {
      await this.close()
      for (const name of STORAGE_TABLES) tables[name].clear()
      await blobs.clear()
      if (typeof globalThis.indexedDB?.deleteDatabase === 'function') {
        await new Promise((resolve) => {
          const req = globalThis.indexedDB.deleteDatabase(dbName)
          req.onsuccess = () => resolve()
          req.onerror = () => resolve()
          req.onblocked = () => resolve()
        })
      }
    }
  }
}
