import { definePlugin } from 'coralite'

/** Level 3, position 25 — persistent sessions with WebRTC media, heartbeats, and KT signal verification. */
export default definePlugin({
  name: 'session',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      list: () => [],
      active: () => [],
      localStream: () => null,
      remoteStreams: () => [],
      peerStates: () => ({})
    })
  },
  client: {
    context: async (_pluginContext) => {
      const {
        acquireLocalMedia,
        createPeerManager,
        signSignalEnvelope,
        verifySignalEnvelope
      } = await import('../lib/realtime/webrtc-media.js')

      const localSessions = new Map()
      const sessionMedia = new Map() // sessionId -> { peerManager, heartbeatTimer, clientId, mediaState, mediaError }
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb()
      }

      const startSessionMedia = async (instanceContext, roomId, sessionId, mode, clientId, token) => {
        if (sessionMedia.has(sessionId)) return sessionMedia.get(sessionId)

        let turn = null
        try {
          turn = await instanceContext?.turn?.credentials?.()
        } catch {}
        const iceServers = turn ? [{
          urls: turn.urls,
          username: turn.username,
          credential: turn.credential
        }] : []

        const media = await acquireLocalMedia({ audio: true, video: mode === 'video' })
        const peerManager = createPeerManager({
          iceServers,
          localStream: media.stream,
          onRemoteStream: () => notify(),
          onPeerState: () => notify()
        })

        let heartbeatTimer = null
        if (token && typeof globalThis.fetch === 'function') {
          heartbeatTimer = setInterval(() => {
            void fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
              body: JSON.stringify({ client_id: clientId })
            }).catch(() => {})
          }, 30_000)
          heartbeatTimer?.unref?.()
        }

        const record = {
          peerManager,
          heartbeatTimer,
          clientId,
          mediaState: media.mediaState,
          mediaError: media.error
        }
        sessionMedia.set(sessionId, record)
        return record
      }

      const stopSessionMedia = (sessionId) => {
        const record = sessionMedia.get(sessionId)
        if (!record) return
        if (record.heartbeatTimer) clearInterval(record.heartbeatTimer)
        record.peerManager?.closeAll()
        sessionMedia.delete(sessionId)
      }

      const getRecord = (sessionId) => {
        if (sessionId) return sessionMedia.get(sessionId) ?? null
        return sessionMedia.values().next().value ?? null
      }

      return (instanceContext) => ({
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
        localStream(sessionId) {
          return getRecord(sessionId)?.peerManager?.getLocalStream() ?? null
        },
        remoteStreams(sessionId) {
          return getRecord(sessionId)?.peerManager?.getRemoteStreams() ?? []
        },
        peerStates(sessionId) {
          return getRecord(sessionId)?.peerManager?.getPeerStates() ?? {}
        },
        async create(roomId, { title = 'Hangout', mode = 'voice', type = 'voice' } = {}) {
          const sessionId = `sess-${crypto.randomUUID().slice(0, 8)}`
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          let serverData = {}
          let clientId = 'client-web'

          if (token && typeof globalThis.fetch === 'function') {
            try {
              const devRes = await fetch('/api/v1/users/me/devices', {
                headers: { authorization: `Bearer ${token}` }
              })
              const devBody = devRes.ok ? await devRes.json().catch(() => ({})) : {}
              clientId = devBody.devices?.[0]?.client_id ?? 'client-web'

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

          const finalId = serverData.id ?? sessionId
          const mediaRec = await startSessionMedia(instanceContext, roomId, finalId, mode, clientId, token)

          const entry = {
            id: finalId,
            roomId,
            type,
            title: String(title || 'Hangout').trim(),
            mode,
            participants: ['You'],
            mediaState: mediaRec.mediaState,
            mediaError: mediaRec.mediaError,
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
          let clientId = 'client-web'
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const devRes = await fetch('/api/v1/users/me/devices', {
                headers: { authorization: `Bearer ${token}` }
              })
              const devBody = devRes.ok ? await devRes.json().catch(() => ({})) : {}
              clientId = devBody.devices?.[0]?.client_id ?? 'client-web'
              const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/join`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ client_id: clientId })
              })
              if (response.ok) serverData = await response.json().catch(() => ({}))
            } catch {}
          }
          const existing = localSessions.get(sessionId)
          const mediaRec = await startSessionMedia(
            instanceContext,
            roomId,
            sessionId,
            existing?.mode ?? 'voice',
            clientId,
            token
          )
          if (existing) {
            existing.mediaState = mediaRec.mediaState
            existing.mediaError = mediaRec.mediaError
            if (!existing.participants.includes('You')) {
              existing.participants = [...existing.participants, 'You']
            }
            notify()
          }
          return { ...(existing ?? {}), mediaState: mediaRec.mediaState, ...serverData }
        },
        async leave(roomId, sessionId) {
          stopSessionMedia(sessionId)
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
        async sendSignal(roomId, sessionId, signalObj, ed25519PrivateKey) {
          const envelope = await signSignalEnvelope(signalObj, ed25519PrivateKey)
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (typeof globalThis.fetch === 'function') {
            await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/signal`, {
              method: 'POST',
              headers: token
                ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
                : { 'content-type': 'application/json' },
              body: JSON.stringify(envelope)
            })
          }
          return envelope
        },
        /** Server relays signals but does not verify the envelope; clients verify against KT identity. */
        verifySignal: async (envelope, identityPublicKey) => {
          if (typeof envelope?.payload === 'string' && typeof envelope?.signature === 'string') {
            return (await verifySignalEnvelope(envelope, identityPublicKey)) !== null
          }
          const key = await crypto.subtle.importKey('raw', identityPublicKey, { name: 'Ed25519' }, false, ['verify'])
          return crypto.subtle.verify('Ed25519', key, envelope.signature, envelope.payload)
        },
        decodeVerifiedSignal: (envelope, identityPublicKey) => verifySignalEnvelope(envelope, identityPublicKey)
      })
    }
  }
})
