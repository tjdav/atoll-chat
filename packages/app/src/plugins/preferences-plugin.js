import { definePlugin } from 'coralite'

/**
 * Level 2, position 16 - encrypted preferences with app:/ext:/room: prefixes
 * and subscriptions.
 *
 * Values are cached in memory for synchronous reads (loaded when the plugin
 * context initialises from `user_preferences`) and persisted encrypted with
 * `preferences_key` (AES-256-GCM, AAD = the full preference key, spec §3.10).
 */
export default definePlugin({
  name: 'preferences',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ get: () => null })
  },
  client: {
    context: async (_pluginContext) => {
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const values = new Map()
      const subscribers = new Map()

      let loadedFor = null
      let repo = null
      let keyBytes = null
      let loading = Promise.resolve()
      let writes = Promise.resolve()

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

      const persist = (key) => {
        writes = writes.then(async () => {
          await loading
          if (!repo || !keyBytes) return
          if (values.has(key)) {
            await repo.upsert({
              key,
              value_encrypted: await seal(key, values.get(key)),
              user_seq: 0,
              updated_at: Date.now()
            })
          } else {
            await repo.remove(key)
          }
        }).catch(() => {})
      }

      const api = {
        get: (key) => values.get(key) ?? null,
        keys: () => [...values.keys()],
        set: (key, value) => {
          if (typeof key !== 'string' || !key) throw new Error('Preference key must be a non-empty string')
          if (key.startsWith('_')) throw new Error('Preference keys cannot start with _')
          values.set(key, value)
          notify(key, value)
          persist(key)
        },
        delete: (key) => {
          const existed = values.delete(key)
          if (existed) {
            notify(key, null)
            persist(key)
          }
          return existed
        },
        /** Resolves once every queued write has hit the database. */
        ready: () => loading,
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

      return (instanceContext) => {
        loading = loadFor(instanceContext, instanceContext?.auth?.session?.()?.user_id ?? null)
        instanceContext?.auth?.onSessionChange?.((session) => {
          loading = loadFor(instanceContext, session?.user_id ?? null)
        })
        return api
      }
    }
  }
})
