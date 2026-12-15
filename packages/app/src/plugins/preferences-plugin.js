import { definePlugin } from 'coralite'

/**
 * Level 2, position 16 - encrypted preferences with app:/ext:/room: prefixes
 * and subscriptions.
 *
 * Values are cached in memory for synchronous reads (loaded when the plugin
 * context initialises from `user_preferences`) and persisted encrypted with
 * `preferences_key` (AES-256-GCM, AAD = the full preference key, spec §3.10).
 * `set` and `delete` update the cache synchronously but return a promise that
 * resolves once the write (and server mirror) settled.
 */
export default definePlugin({
  name: 'preferences',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ get: () => null })
  },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const values = new Map()
      const subscribers = new Map()

      let loadedFor = null
      let repo = null
      let keyBytes = null
      let loading = Promise.resolve()
      let writes = Promise.resolve()
      // Server cap on the encrypted value (capabilities can lower it).
      let maxEncryptedBytes = 131072
      // AES-GCM overhead: 12-byte IV + 16-byte tag.
      const SEAL_OVERHEAD = 28

      const decode = (value) => {
        if (value instanceof Uint8Array) return value
        let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
      }

      const importKey = (usages) =>
        crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, usages)

      const seal = async (key, value) => {
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(key) },
          await importKey(['encrypt']),
          encoder.encode(JSON.stringify(value))
        ))
        const blob = new Uint8Array(iv.length + ciphertext.length)
        blob.set(iv, 0)
        blob.set(ciphertext, iv.length)
        return blob
      }

      const openValue = async (key, blob) => {
        const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(key) },
          await importKey(['decrypt']),
          bytes.slice(12)
        )
        return JSON.parse(decoder.decode(plaintext))
      }

      const notify = (key, value) => {
        for (const cb of subscribers.get(key) ?? []) cb(value)
      }

      const loadFor = async (instanceContext, userId) => {
        if (!userId) {
          // Only a sign-out (a previous user) discards values: components
          // mount frequently without a session and must not wipe the cache.
          if (loadedFor !== null) values.clear()
          loadedFor = null
          repo = null
          return
        }
        if (loadedFor === userId) return
        const switching = loadedFor !== null && loadedFor !== userId

        let raw = null
        try {
          raw = await instanceContext?.secureStorage?.get?.('derived:preferences_key')
        } catch {}
        keyBytes = raw ? decode(raw) : null

        let sqlite = null
        if (keyBytes) {
          try {
            sqlite = await instanceContext?.storage?.openSqlite?.(userId)
          } catch {}
        }
        repo = sqlite?.repos?.userPreferences ?? null

        if (switching) values.clear()
        if (repo) {
          for (const row of await repo.all()) {
            try {
              values.set(row.key, await openValue(row.key, row.value_encrypted))
            } catch {}
          }
        }
        loadedFor = userId
        // Late-loaded values must reach already-mounted subscribers.
        for (const [key, value] of values) notify(key, value)
      }

      const toBase64Url = (bytes) => {
        let binary = ''
        for (const byte of bytes) binary += String.fromCharCode(byte)
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      }

      /** Mirrors one preference to the server (opaque encrypted blob). */
      const pushToServer = async (key, sealed) => {
        const token = getSessionToken()
        if (!token || typeof globalThis.fetch !== 'function') return false
        const url = `/api/v1/users/me/preferences/${encodeURIComponent(key)}`
        const headers = { authorization: `Bearer ${token}` }
        const res = sealed
          ? await fetch(url, {
              method: 'PATCH',
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({ value: toBase64Url(sealed) })
            })
          : await fetch(url, { method: 'DELETE', headers })
        return Boolean(res?.ok)
      }

      /**
       * Applies a change announced by `preference.updated`: the event only
       * carries the key, so the opaque value is refetched.
       */
      const applyRemotePreference = async (key) => {
        if (!key || !repo) return false
        const token = getSessionToken()
        if (!token || typeof globalThis.fetch !== 'function') return false
        const url = `/api/v1/users/me/preferences/${encodeURIComponent(key)}`
        const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } }).catch(() => null)
        if (!res) return false
        if (res.status === 404) {
          await repo.remove(key)
        } else if (res.ok) {
          const row = await res.json().catch(() => null)
          if (!row?.key) return false
          await repo.upsert({
            key: row.key,
            value_encrypted: decode(row.value),
            user_seq: row.user_seq ?? 0,
            updated_at: Date.now()
          })
        } else {
          return false
        }
        await api.reload()
        return true
      }

      const persist = (key) => {
        return (writes = writes.then(async () => {
          await loading
          if (!repo || !keyBytes) return
          let sealed = null
          if (values.has(key)) {
            sealed = await seal(key, values.get(key))
            await repo.upsert({
              key,
              value_encrypted: sealed,
              user_seq: 0,
              updated_at: Date.now()
            })
          } else {
            await repo.remove(key)
          }
          // The server copy keeps other devices in sync; a failure keeps the
          // local value and the next sync retries the delta.
          await pushToServer(key, sealed).catch(() => false)
        }).catch(() => {}))
      }

      const api = {
        get: (key) => values.get(key) ?? null,
        keys: () => [...values.keys()],
        /** Encrypted size limit from the server capability. */
        maxBytes: () => maxEncryptedBytes,
        set: (key, value) => {
          if (typeof key !== 'string' || !key) throw new Error('Preference key must be a non-empty string')
          if (key.startsWith('_')) throw new Error('Preference keys cannot start with _')
          const size = encoder.encode(JSON.stringify(value)).length + SEAL_OVERHEAD
          if (size > maxEncryptedBytes) {
            throw new Error(`Preference '${key}' exceeds the ${maxEncryptedBytes}-byte limit`)
          }
          values.set(key, value)
          notify(key, value)
          return persist(key)
        },
        /** Resolves to whether the key existed once the removal persisted. */
        delete: (key) => {
          const existed = values.delete(key)
          if (!existed) return Promise.resolve(false)
          notify(key, null)
          return persist(key).then(() => true)
        },
        /** Resolves once every queued write has hit the database. */
        ready: () => loading,
        /**
         * Re-reads the local rows after a sync delta and notifies changed
         * keys, so server-side preference updates reach live subscribers.
         */
        reload: async () => {
          await loading
          if (!repo) return false
          const next = new Map()
          for (const row of await repo.all()) {
            try {
              next.set(row.key, await openValue(row.key, row.value_encrypted))
            } catch {}
          }
          for (const key of [...values.keys()]) {
            if (next.has(key)) continue
            values.delete(key)
            notify(key, null)
          }
          for (const [key, value] of next) {
            values.set(key, value)
            notify(key, value)
          }
          return true
        },
        settled: () => writes,
        subscribe: (key, callback, opts) => {
          const signal = opts?.signal ?? (opts instanceof AbortSignal ? opts : undefined)
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          const unsub = () => subscribers.get(key)?.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },
        forExtension: (extensionId) => {
          const prefix = `ext:${extensionId}:`
          const assertKey = (key) => {
            if (typeof key !== 'string' || !key) throw new Error('Extension preference key must be a non-empty string')
            if (key.startsWith('_') || key.startsWith('app:')) {
              throw new Error(`Extension '${extensionId}' cannot access reserved preference key '${key}'`)
            }
          }
          return {
            get: (key) => { assertKey(key); return api.get(`${prefix}${key}`) },
            set: (key, value) => { assertKey(key); return api.set(`${prefix}${key}`, value) },
            delete: (key) => { assertKey(key); return api.delete(`${prefix}${key}`) },
            subscribe: (key, cb, opts) => { assertKey(key); return api.subscribe(`${prefix}${key}`, cb, opts) }
          }
        }
      }

      const loadInstance = (instanceContext, userId) => loadFor(instanceContext, userId).then(async () => {
        const capabilities = await instanceContext?.capabilities?.get?.().catch?.(() => null)
        const limit = Number(capabilities?.preferences_max_encrypted_bytes)
        if (Number.isFinite(limit) && limit > 0) maxEncryptedBytes = limit
      })

      return (instanceContext) => {
        loading = loadInstance(instanceContext, instanceContext?.auth?.session?.()?.user_id ?? null)
        instanceContext?.auth?.onSessionChange?.((session) => {
          loading = loadInstance(instanceContext, session?.user_id ?? null)
        })
        // Live cross-device updates arrive on the user channel.
        instanceContext?.socket?.on?.(SOCKET_EVENTS.preferenceUpdated, (event) => applyRemotePreference(event?.key))
        return api
      }
    }
  }
})
