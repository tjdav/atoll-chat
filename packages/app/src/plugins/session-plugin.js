import { definePlugin } from 'coralite'

/** Level 3, position 25 — persistent sessions with client-side signal verification. */
export default definePlugin({
  name: 'session',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      list: () => [],
      active: () => []
    })
  },
  client: {
    context: (_pluginContext) => {
      const localSessions = new Map()
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb()
      }

      return (_instanceContext) => ({
        onChange(callback, signal) {
          listeners.add(callback)
          const unsub = () => listeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },
        active(roomId = null) {
          const all = Array.from(localSessions.values())
          return roomId ? all.filter((s) => s.roomId === roomId) : all
        },
        async create(roomId, { title = 'Hangout', mode = 'voice', type = 'voice' } = {}) {
          const sessionId = `sess-${crypto.randomUUID().slice(0, 8)}`
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          let serverData = {}

          if (token && typeof globalThis.fetch === 'function') {
            try {
              const metaBytes = new TextEncoder().encode(JSON.stringify({ title, mode }))
              const metaB64Url = btoa(String.fromCharCode(...metaBytes))
                .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ extension_id: 'core.hangouts', session_type: type, metadata: metaB64Url })
              })
              if (res.ok) serverData = await res.json().catch(() => ({}))
            } catch {}
          }

          const entry = {
            id: serverData.id ?? sessionId,
            roomId,
            type,
            title: String(title || 'Hangout').trim(),
            mode,
            participants: ['You'],
            createdAt: Date.now(),
            ...serverData
          }
          localSessions.set(entry.id, entry)
          notify()
          return entry
        },
        async list(roomId) {
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, {
                headers: { authorization: `Bearer ${token}` }
              })
              if (response.ok) {
                const remote = await response.json()
                const items = Array.isArray(remote) ? remote : (remote.sessions ?? [])
                for (const s of items) {
                  if (s?.id) localSessions.set(s.id, { roomId, ...s })
                }
              }
            } catch {}
          }
          return Array.from(localSessions.values()).filter((s) => !roomId || s.roomId === roomId)
        },
        async join(roomId, sessionId) {
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          let serverData = {}
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const devRes = await fetch('/api/v1/users/me/devices', {
                headers: { authorization: `Bearer ${token}` }
              })
              const devBody = devRes.ok ? await devRes.json().catch(() => ({})) : {}
              const clientId = devBody.devices?.[0]?.client_id ?? 'client-web'
              const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/join`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ client_id: clientId })
              })
              if (response.ok) serverData = await response.json().catch(() => ({}))
            } catch {}
          }
          const existing = localSessions.get(sessionId)
          if (existing && !existing.participants.includes('You')) {
            existing.participants = [...existing.participants, 'You']
            notify()
          }
          return { ...(existing ?? {}), ...serverData }
        },
        async leave(roomId, sessionId) {
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const devRes = await fetch('/api/v1/users/me/devices', {
                headers: { authorization: `Bearer ${token}` }
              })
              const devBody = devRes.ok ? await devRes.json().catch(() => ({})) : {}
              const clientId = devBody.devices?.[0]?.client_id ?? 'client-web'
              await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/leave`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ client_id: clientId })
              })
            } catch {}
          }
          localSessions.delete(sessionId)
          notify()
        },
        /** Server relays signals but does not verify the envelope; clients verify against KT identity. */
        verifySignal: async (envelope, identityPublicKey) => {
          const key = await crypto.subtle.importKey('raw', identityPublicKey, { name: 'Ed25519' }, false, ['verify'])
          return crypto.subtle.verify('Ed25519', key, envelope.signature, envelope.payload)
        }
      })
    }
  }
})
