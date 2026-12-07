import { definePlugin } from 'coralite'

/** Level 2, position 15 — cursor-based delta sync engine (/api/v1/users/me/sync?since_seq=). */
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
            const db = instanceContext?.storage?.open?.(userId)
            const sqlite = instanceContext?.auth?.session?.()?.user_id && instanceContext?.storage?.openSqlite
              ? await instanceContext.storage.openSqlite(userId).catch(() => null)
              : null

            if (sqlite) {
              const saved = Number(await sqlite.meta.get('last_user_seq'))
              if (Number.isFinite(saved) && saved > currentCursor) {
                currentCursor = saved
              }
            } else if (db && typeof db.get === 'function') {
              const saved = await db.get('meta', 'user_seq')
              if (typeof saved === 'number' && saved > currentCursor) {
                currentCursor = saved
              }
            }

            const token = options.token ??
              (await instanceContext?.secureStorage?.get?.('session_token')) ??
              getSessionToken()

            const headers = token ? { authorization: `Bearer ${token}` } : {}
            const res = await fetch(`/api/v1/users/me/sync?since_seq=${encodeURIComponent(currentCursor)}`, { headers })
            if (!res.ok) throw new Error(`Sync failed with ${res.status}`)
            const delta = await res.json().catch(() => ({}))

            if (sqlite) {
              for (const room of delta.rooms ?? []) {
                if (!room?.id) continue
                await sqlite.repos.rooms.upsert({
                  room_id: room.id,
                  name: room.name ?? null,
                  created_at: room.created_at ?? room.createdAt ?? Date.now(),
                  updated_at: room.updated_at ?? room.updatedAt ?? Date.now(),
                  left_at: room.left_at ?? null,
                  requires_rejoin: room.requires_rejoin ? 1 : 0
                })
              }
              for (const msg of delta.messages ?? []) {
                const msgId = msg?.id ?? msg?.message_id
                if (!msgId) continue
                await sqlite.repos.messages.upsert({
                  message_id: msgId,
                  room_id: msg.room_id ?? '',
                  sender_id: msg.sender_id ?? 'member',
                  sender_type: msg.sender_type ?? 'user',
                  epoch: msg.epoch ?? 0,
                  seq: msg.seq ?? 0,
                  content_type: msg.content_type ?? 'application',
                  ciphertext: toBytes(msg.ciphertext),
                  plaintext: msg.plaintext ?? null,
                  created_at: toMillis(msg.created_at)
                })
              }
            }

            if (db && typeof db.put === 'function') {
              for (const room of delta.rooms ?? []) {
                if (room?.id) await db.put('rooms', room.id, room)
              }
              for (const msg of delta.messages ?? []) {
                const msgId = msg?.id ?? msg?.message_id
                if (msgId) await db.put('messages', msgId, msg)
              }
              for (const rs of delta.read_states ?? []) {
                if (rs?.room_id) await db.put('read_state', rs.room_id, rs)
              }
            }

            const nextSeq = delta.next_seq ?? delta.latest_seq ?? delta.user_seq
            if (typeof nextSeq === 'number' && nextSeq >= currentCursor) {
              currentCursor = nextSeq
              if (sqlite) {
                await sqlite.meta.set('last_user_seq', currentCursor)
              } else if (db && typeof db.put === 'function') {
                await db.put('meta', 'user_seq', currentCursor)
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
