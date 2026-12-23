import { definePlugin } from 'coralite'

/**
 * Level 2, position 15 — cursor-based delta sync engine (/api/v1/users/me/sync?since_seq=).
 *
 * The server's sync contract covers user-scoped state rows only (read state,
 * preferences, device names, starred items, bot settings, room order and the
 * cursor). Rooms and message history are loaded by their dedicated endpoints
 * (`/api/v1/rooms`, `/api/v1/rooms/{id}/messages`).
 */
export default definePlugin({
  name: 'sync',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ status: () => 'idle', cursor: () => 0 })
  },
  client: {
    context: async (_pluginContext) => {
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      let status = 'idle'
      let currentCursor = 0
      const listeners = new Set()

      const setStatus = (next) => {
        status = next
        for (const cb of listeners) cb(status)
      }

      const toBytes = (value) => {
        if (value instanceof Uint8Array) return value
        if (typeof value !== 'string' || !value) return new Uint8Array()
        try {
          let b64 = value.replace(/-/g, '+').replace(/_/g, '/')
          while (b64.length % 4) b64 += '='
          return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
        } catch {
          return new Uint8Array()
        }
      }

      const toMillis = (value) => {
        if (typeof value === 'number') return value
        const parsed = Date.parse(value ?? '')
        return Number.isFinite(parsed) ? parsed : Date.now()
      }

      return (instanceContext) => ({
        status: () => status,
        cursor: () => currentCursor,

        onStatus(callback, signal) {
          listeners.add(callback)
          const unsub = () => listeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async sync(options = {}) {
          setStatus('syncing')
          try {
            const userId = options.userId ?? instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
            const sqlite = instanceContext?.auth?.session?.()?.user_id && instanceContext?.storage?.openSqlite
              ? await instanceContext.storage.openSqlite(userId).catch(() => null)
              : null

            if (sqlite) {
              const saved = Number(await sqlite.meta.get('last_user_seq'))
              if (Number.isFinite(saved) && saved > currentCursor) {
                currentCursor = saved
              }
            }

            const token = options.token ??
              (await instanceContext?.secureStorage?.get?.('session_token')) ??
              getSessionToken()

            // No session yet: keep local data instead of sending an
            // unauthenticated request (the server answers 401).
            if (!token) {
              setStatus('idle')
              return { cursor: currentCursor, delta: null, synced: false }
            }

            const headers = { authorization: `Bearer ${token}` }
            let delta = {}
            let fullResync = false
            // The server can ask for a full resync (schema or data reset):
            // discard the cursor, fetch from zero once, then apply normally.
            for (let attempt = 0; attempt < 2; attempt += 1) {
              const res = await fetch(`/api/v1/users/me/sync?since_seq=${encodeURIComponent(currentCursor)}`, { headers })
              if (!res.ok) throw new Error(`Sync failed with ${res.status}`)
              delta = await res.json().catch(() => ({}))
              if (!delta.full_resync_required || currentCursor === 0) break
              currentCursor = 0
              fullResync = true
              if (sqlite) await sqlite.meta.set('last_user_seq', 0)
            }

            let appliedPreferences = false
            if (sqlite) {
              // One transaction: a partial apply never advances the cursor.
              await sqlite.driver.transaction(async () => {
                // Server-ahead rows without tombstones (bot settings) get a
                // clean slate on full resync so removals do not linger.
                if (fullResync) {
                  await sqlite.repos.starredItems.clear()
                  await sqlite.repos.botSettings.clear()
                }
                // The server's room order is authoritative across devices.
                const roomOrder = delta.room_order?.room_ids
                if (Array.isArray(roomOrder)) {
                  const now = Date.now()
                  await sqlite.driver.run('DELETE FROM room_order')
                  for (const [position, roomId] of roomOrder.entries()) {
                    if (!roomId) continue
                    await sqlite.repos.roomOrder.upsert({ room_id: String(roomId), position, updated_at: now })
                  }
                }
                // Read markers are per user and sync across devices; a deleted
                // row is removed locally rather than kept stale.
                for (const read of delta.read_state ?? delta.read_states ?? []) {
                  if (!read?.room_id) continue
                  if (read.deleted_at) {
                    await sqlite.repos.readState.remove(read.room_id).catch(() => {})
                    continue
                  }
                  await sqlite.repos.readState.upsert({
                    room_id: read.room_id,
                    last_read_message_id: read.last_read_message_id ?? null,
                    updated_at: toMillis(read.updated_at)
                  })
                }
                // Device names are encrypted with the profile key; the
                // devices view decrypts them from this local cache.
                for (const device of delta.device_state ?? []) {
                  if (!device?.device_id) continue
                  if (device.deleted_at) {
                    await sqlite.repos.deviceNames.remove(device.device_id).catch(() => {})
                    continue
                  }
                  await sqlite.repos.deviceNames.upsert({
                    device_id: device.device_id,
                    encrypted_device_name: toBytes(device.encrypted_device_name),
                    user_seq: device.user_seq ?? 0,
                    updated_at: toMillis(device.updated_at)
                  })
                }
                // Preferences are opaque encrypted blobs; the preferences
                // plugin decrypts them and notifies live subscribers.
                for (const pref of delta.user_preferences ?? []) {
                  if (!pref?.key) continue
                  await sqlite.repos.userPreferences.upsert({
                    key: pref.key,
                    value_encrypted: toBytes(pref.value),
                    user_seq: pref.user_seq ?? 0,
                    updated_at: Date.now()
                  })
                  appliedPreferences = true
                }
                // Starred items are v1.1 in the client, but the server already
                // syncs them (including delete tombstones); keep the local
                // projection ready for the deferred UI.
                for (const item of delta.starred_items ?? []) {
                  if (!item?.item_id || !item?.item_type) continue
                  await sqlite.repos.starredItems.upsert({
                    item_id: item.item_id,
                    item_type: item.item_type,
                    room_id: item.room_id ?? '',
                    user_seq: item.user_seq ?? 0,
                    starred_at: toMillis(item.starred_at),
                    deleted_at: item.deleted_at ? toMillis(item.deleted_at) : null
                  })
                }
                // Bot settings are opaque to the client; secret settings have
                // no client-side ciphertext. Persist both shapes for the
                // deferred bots UI and live owner events.
                for (const setting of delta.bot_settings ?? []) {
                  if (!setting?.bot_id || !setting?.key) continue
                  await sqlite.repos.botSettings.upsert({
                    bot_id: setting.bot_id,
                    key: setting.key,
                    is_secret: setting.is_secret ? 1 : 0,
                    value_encrypted_client: setting.value_encrypted_client == null
                      ? null
                      : toBytes(setting.value_encrypted_client),
                    user_seq: setting.user_seq ?? 0,
                    updated_at: Date.now()
                  })
                }
              })
            }

            if (appliedPreferences) await instanceContext?.preferences?.reload?.()

            const nextSeq = delta.max_seq ?? delta.next_seq ?? delta.latest_seq ?? delta.user_seq
            if (typeof nextSeq === 'number' && nextSeq >= currentCursor) {
              currentCursor = nextSeq
              if (sqlite) {
                await sqlite.meta.set('last_user_seq', currentCursor)
              }
            }

            setStatus('idle')
            return { cursor: currentCursor, delta }
          } catch (err) {
            setStatus('error')
            throw err
          }
        },

        async flush() {
          setStatus('syncing')
          setStatus('idle')
        }
      })
    }
  }
})
