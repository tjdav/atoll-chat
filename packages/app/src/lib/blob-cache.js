/**
 * In-memory, refcounted LRU cache for decrypted attachment bytes.
 *
 * Decrypted content is never written to disk (client spec §5.3, V2-85).
 * Object URLs are revoked when an entry is evicted or cleared, and entries
 * held by a consumer (refs > 0) are never evicted.
 *
 * @param {{ maxEntries?: number, maxBytes?: number, createUrl?: (bytes: Uint8Array, type: string) => string }} [options]
 */
export function createBlobCache(options = {}) {
  const maxEntries = options.maxEntries ?? 100
  const maxBytes = options.maxBytes ?? 256 * 1024 * 1024
  const createUrl = options.createUrl ?? ((bytes, type) => URL.createObjectURL(new Blob([bytes], { type })))

  const entries = new Map()
  const touched = new Map()
  let clock = 0
  let totalBytes = 0
  let revoked = 0

  const touch = (id) => {
    clock += 1
    touched.set(id, clock)
  }

  const drop = (id) => {
    const entry = entries.get(id)
    if (!entry) return
    if (entry.url) {
      URL.revokeObjectURL(entry.url)
      revoked += 1
    }
    totalBytes -= entry.bytes?.byteLength ?? 0
    entries.delete(id)
    touched.delete(id)
  }

  const evict = () => {
    while (entries.size > maxEntries || totalBytes > maxBytes) {
      let victim = null
      for (const [id, entry] of entries) {
        if (entry.refs > 0) continue
        if (victim === null || touched.get(id) < touched.get(victim)) victim = id
      }
      if (victim === null) break
      drop(victim)
    }
  }

  return {
    /**
     * Adds (or reuses) an entry and takes a reference to it.
     *
     * @param {string} id
     * @param {Uint8Array} bytes
     * @param {string} [type]
     * @returns {string | null} object URL for the entry
     */
    retain(id, bytes, type = 'application/octet-stream') {
      if (!id || !bytes) return null
      let entry = entries.get(id)
      if (!entry) {
        entry = { bytes, type, refs: 0, url: null }
        entries.set(id, entry)
        totalBytes += bytes.byteLength ?? 0
      }
      entry.refs += 1
      touch(id)
      evict()
      return this.url(id)
    },

    /**
     * Stores bytes without taking a reference (evictable immediately).
     *
     * @param {string} id
     * @param {Uint8Array} bytes
     * @param {string} [type]
     */
    put(id, bytes, type = 'application/octet-stream') {
      if (!id || !bytes) return null
      let entry = entries.get(id)
      if (!entry) {
        entry = { bytes, type, refs: 0, url: null }
        entries.set(id, entry)
        totalBytes += bytes.byteLength ?? 0
      }
      touch(id)
      evict()
      return this.url(id)
    },

    /** Object URL for an entry, created lazily. */
    url(id) {
      const entry = entries.get(id)
      if (!entry) return null
      if (!entry.url) entry.url = createUrl(entry.bytes, entry.type)
      touch(id)
      return entry.url
    },

    /** Raw bytes for an entry, without taking a reference. */
    get(id) {
      const entry = entries.get(id)
      if (!entry) return null
      touch(id)
      return entry.bytes
    },

    /** Removes an entry and revokes its URL. */
    remove(id) {
      if (!entries.has(id)) return false
      drop(id)
      return true
    },

    /** Drops one reference; the entry becomes evictable at zero. */
    release(id) {
      const entry = entries.get(id)
      if (!entry) return false
      entry.refs = Math.max(0, entry.refs - 1)
      evict()
      return true
    },

    stats() {
      return { entries: entries.size, bytes: totalBytes, revoked }
    },

    clear() {
      for (const id of [...entries.keys()]) drop(id)
    }
  }
}

/** Process-wide cache shared by every surface that reads attachments. */
export const blobCache = createBlobCache()
