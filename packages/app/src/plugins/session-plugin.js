import { definePlugin } from 'coralite'

/** Level 3, position 25 — persistent room-scoped sessions with WebRTC media, 15s heartbeats, and KT signal verification. */
export default definePlugin({
  name: 'session',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      list: () => [],
      active: () => [],
      joined: () => null,
      localStream: () => null,
      remoteStreams: () => [],
      peerStates: () => ({})
    })
  },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const {
        createPeerManager,
        signSignalEnvelope,
        verifySignalEnvelope
      } = await import('../lib/realtime/webrtc-media.js')
      const { interpretSessionEvent } = await import('../lib/sessions/events.js')
      const { heartbeatOutcome } = await import('../lib/sessions/heartbeat.js')

      const HEARTBEAT_INTERVAL_MS = 15_000
      const MAX_HEARTBEAT_FAILURES = 3

      const sessionsById = new Map() // sessionId -> persistent session record
      const sessionMedia = new Map() // sessionId -> { peerManager, heartbeatTimer, clientId, mediaState, mediaError }
      let joinedState = null // { sessionId, roomId, state, micEnabled, cameraEnabled, speakerEnabled, roster, mediaState, mediaError, consecutiveHeartbeatFailures }
      let signalUnsub = null
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb()
      }

      const getToken = () => getSessionToken()

      const decodeBase64Url = (value) => {
        let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
      }

      const encodeBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

      /** Decrypts the room's RMK from room_secrets, or null. */
      const roomRmk = async (instanceContext, roomId) => {
        const userId = instanceContext.auth.session()?.user_id
        if (!userId) return null
        try {
          const { decryptJson } = await import('../lib/crypto/rmk.js')
          const sqlite = await instanceContext.storage.openSqlite(userId)
          const secret = await sqlite?.repos?.roomSecrets?.get?.(roomId)
          if (!secret?.rmk_encrypted) return null
          const rawExportKey = await instanceContext.secureStorage.get('derived:identity_private_key')
          const exportBytes = typeof rawExportKey === 'string' ? decodeBase64Url(rawExportKey) : rawExportKey
          const key = instanceContext.auth.roomSecretsKey(exportBytes)
          const sealed = JSON.parse(new TextDecoder().decode(secret.rmk_encrypted))
          const encoded = await decryptJson(key, sealed)
          return typeof encoded === 'string' ? decodeBase64Url(encoded) : new Uint8Array(encoded)
        } catch {
          return null
        }
      }

      const getClientId = async (token) => {
        if (!token || typeof globalThis.fetch !== 'function') return 'client-web'
        try {
          const devRes = await fetch('/api/v1/users/me/devices', {
            headers: { authorization: `Bearer ${token}` }
          })
          const devBody = devRes.ok ? await devRes.json().catch(() => ({})) : {}
          return devBody.devices?.[0]?.client_id ?? 'client-web'
        } catch {
          return 'client-web'
        }
      }

      /**
       * Session metadata is encrypted with the RMK-derived key when the room
       * key is available, and falls back to plain base64 JSON otherwise.
       */
      const encodeMetadata = async (instanceContext, roomId, { name, icon, description }) => {
        const payload = {
          schema_version: 1,
          name: String(name || 'The Lounge').trim(),
          icon: icon || 'headphones-round',
          description: String(description || '').trim()
        }
        const rmk = await roomRmk(instanceContext, roomId)
        if (rmk) {
          const { deriveSessionMetadataKey, encryptJson } = await import('../lib/crypto/rmk.js')
          const sealed = await encryptJson(deriveSessionMetadataKey(rmk), payload)
          return encodeBase64Url(new TextEncoder().encode(JSON.stringify(sealed)))
        }
        return encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
      }

      const decodeMetadata = async (instanceContext, roomId, raw) => {
        if (!raw || typeof raw !== 'string') return {}
        try {
          const bytes = decodeBase64Url(raw)
          const parsed = JSON.parse(new TextDecoder().decode(bytes))
          if (parsed?.iv && parsed?.ct) {
            const rmk = await roomRmk(instanceContext, roomId)
            if (!rmk) return {}
            const { deriveSessionMetadataKey, decryptJson } = await import('../lib/crypto/rmk.js')
            return await decryptJson(deriveSessionMetadataKey(rmk), parsed)
          }
          return {
            name: parsed.name || parsed.title || undefined,
            icon: parsed.icon || undefined,
            description: parsed.description || ''
          }
        } catch {
          return {}
        }
      }

      const stopSessionMedia = (sessionId) => {
        const record = sessionMedia.get(sessionId)
        if (!record) return
        if (record.heartbeatTimer) clearInterval(record.heartbeatTimer)
        record.peerManager?.closeAll()
        record.voiceHandle.dispose()
        sessionMedia.delete(sessionId)
      }

      const startSessionMedia = async (instanceContext, roomId, sessionId, clientId, token) => {
        if (sessionMedia.has(sessionId)) return sessionMedia.get(sessionId)

        let turn = null
        try {
          turn = await instanceContext.turn.credentials()
        } catch {}
        const iceServers = turn ? [{
          urls: turn.urls,
          username: turn.username,
          credential: turn.credential
        }] : []

        const media = await instanceContext.voiceEnhance.acquire({
          scope: 'sessions',
          audio: true,
          video: false
        })
        let record = null
        let peerManager = null
        const syncReferences = () => {
          if (!record) return
          const streams = peerManager?.getRemoteStreams?.() ?? []
          record.voiceHandle.setReferences(streams.map((entry) => entry?.stream).filter(Boolean))
        }
        peerManager = createPeerManager({
          iceServers,
          localStream: media.stream,
          onSignalOut: (peerKey, payload) => {
            const [, targetClientId = 'default'] = String(peerKey).split(':')
            Promise.resolve(api.sendSignal(roomId, sessionId, payload, undefined, targetClientId)).catch(() => {})
          },
          onRemoteStream: () => {
            syncReferences()
            notify()
          },
          onPeerState: () => {
            syncReferences()
            notify()
          }
        })

        // Receive side: verify + decrypt session.signal, then feed the peer.
        if (!signalUnsub) {
          const signaling = await createSignaler(instanceContext, roomId, sessionId).catch(() => null)
          if (signaling) {
            signalUnsub = instanceContext.socket.on(SOCKET_EVENTS.sessionSignal, async (event) => {
              if (event?.room_id && event.room_id !== roomId) return
              if (event?.session_id && event.session_id !== sessionId) return
              const senderUserId = event?.sender_user_id
              if (!senderUserId || senderUserId === signaling.userId) return
              try {
                const signal = await signaling.signaler.open({
                  roomId,
                  sessionId,
                  senderUserId,
                  senderClientId: event.sender_client_id,
                  targetClientId: event.target_client_id ?? null,
                  envelope: event.envelope
                })
                await peerManager.handleSignal(
                  `${senderUserId}:${event.sender_client_id ?? 'default'}`,
                  signal,
                  { polite: true }
                )
              } catch {}
            })
          }
        }

        let heartbeatTimer = null
        if (token && typeof globalThis.fetch === 'function') {
          heartbeatTimer = setInterval(async () => {
            if (!joinedState || joinedState.sessionId !== sessionId || joinedState.state !== 'connected') return
            // Backgrounded tabs spend no battery or data on heartbeats; the
            // server may drop the participant and the next tick detects it.
            if (instanceContext.lifecycle.isForeground() === false) return
            let status = null
            try {
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ client_id: clientId })
              })
              status = res.status
            } catch {}
            if (!joinedState || joinedState.sessionId !== sessionId) return
            if (status !== null && status >= 200 && status < 300) {
              joinedState.consecutiveHeartbeatFailures = 0
              return
            }
            joinedState.consecutiveHeartbeatFailures += 1
            const outcome = heartbeatOutcome(status, joinedState.consecutiveHeartbeatFailures, MAX_HEARTBEAT_FAILURES)
            if (outcome === 'disconnect') {
              if (heartbeatTimer) clearInterval(heartbeatTimer)
              joinedState.state = 'disconnected'
              notify()
            }
          }, HEARTBEAT_INTERVAL_MS)
          heartbeatTimer?.unref?.()
        }

        record = {
          peerManager,
          heartbeatTimer,
          clientId,
          mediaState: media.mediaState,
          mediaError: media.error,
          noiseCancellation: media.noiseCancellation !== false,
          voiceHandle: media
        }
        sessionMedia.set(sessionId, record)
        syncReferences()
        return record
      }

      /**
       * Builds a session signaler for one room/session when the RMK and
       * identity key are available. Reverse map: /kt/user/:id is the source of
       * a peer's identity public key.
       */
      const createSignaler = async (instanceContext, roomId, sessionId, ed25519PrivateKey) => {
        const userId = instanceContext.auth.session()?.user_id ?? null
        if (!userId) return null

        const { createSessionSignaler } = await import('../lib/crypto/session-signaling.js')
        const rawExportKey = await instanceContext.secureStorage.get('derived:identity_private_key')
        const exportBytes = typeof rawExportKey === 'string' ? decodeBase64Url(rawExportKey) : rawExportKey
        const identityPrivateKey = ed25519PrivateKey ??
          await instanceContext.auth.deriveIdentityKey(exportBytes)
        const clientId = await getClientId(getToken())

        const signaler = createSessionSignaler({
          getRmk: (targetRoomId) => roomRmk(instanceContext, targetRoomId),
          getIdentityPrivateKey: async () => identityPrivateKey,
          getIdentityPublicKey: async (senderUserId) => {
            const token = getToken()
            const res = await fetch(`/api/v1/kt/user/${encodeURIComponent(senderUserId)}`, {
              headers: token ? { authorization: `Bearer ${token}` } : {}
            })
            if (!res.ok) throw new Error(`KT lookup failed with ${res.status}`)
            const data = await res.json()
            return decodeBase64Url(data.identity_pubkey)
          },
          senderUserId: userId,
          senderClientId: clientId
        })

        return { signaler, userId, clientId }
      }

      const fetchRoster = async (roomId, sessionId, token) => {
        if (!token || typeof globalThis.fetch !== 'function') return [{ user_id: 'self', label: 'You' }]
        try {
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/roster`, {
            headers: { authorization: `Bearer ${token}` }
          })
          if (!res.ok) return [{ user_id: 'self', label: 'You' }]
          const body = await res.json().catch(() => ({}))
          const list = Array.isArray(body) ? body : (body.participants ?? body.roster ?? [])
          if (list.length === 0) return [{ user_id: 'self', label: 'You' }]
          return list.map((p, idx) => ({
            user_id: p.user_id ?? `p-${idx}`,
            label: p.display_name || p.username || (idx === 0 ? 'You' : `Participant ${idx + 1}`),
            client_ids: p.client_ids ?? []
          }))
        } catch {
          return [{ user_id: 'self', label: 'You' }]
        }
      }

      const getRecord = (sessionId) => {
        if (sessionId) return sessionMedia.get(sessionId) ?? null
        if (joinedState) return sessionMedia.get(joinedState.sessionId) ?? null
        return sessionMedia.values().next().value ?? null
      }

      return (instanceContext) => {
        instanceContext.voiceEnhance.subscribe('sessions', (enabled) => {
          if (!joinedState || joinedState.noiseCancellation === enabled) return
          joinedState.noiseCancellation = enabled
          notify()
        })
        const api = {
          onChange(callback, signal) {
            listeners.add(callback)
            const unsub = () => listeners.delete(callback)
            signal?.addEventListener?.('abort', unsub, { once: true })
            return unsub
          },

          active(roomId = null) {
            const all = Array.from(sessionsById.values())
            return roomId ? all.filter((s) => s.roomId === roomId) : all
          },

          joined() {
            if (!joinedState) return null
            const sess = sessionsById.get(joinedState.sessionId)
            return {
              ...joinedState,
              name: sess?.name ?? sess?.title ?? 'Session',
              icon: sess?.icon ?? 'headphones-round',
              description: sess?.description ?? '',
              createdByMe: sess?.createdByMe === true,
              canDelete: sess?.canDelete === true || sess?.createdByMe === true,
              participantCount: sess?.participantCount ?? Math.max(1, joinedState.roster.length)
            }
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

          async list(roomId) {
            const token = getToken()
            if (roomId && token && typeof globalThis.fetch === 'function') {
              try {
                const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, {
                  headers: { authorization: `Bearer ${token}` }
                })
                if (response.ok) {
                  const remote = await response.json().catch(() => ({}))
                  const items = Array.isArray(remote) ? remote : (remote.sessions ?? [])
                  const seenIds = new Set()
                  for (const s of items) {
                    if (!s?.id) continue
                    seenIds.add(s.id)
                    const existing = sessionsById.get(s.id)
                    const decoded = await decodeMetadata(instanceContext, roomId, s.metadata)
                    const name = decoded.name || existing?.name || existing?.title || 'Session'
                    const icon = decoded.icon || existing?.icon || 'headphones-round'
                    const description = decoded.description ?? existing?.description ?? ''
                    const participantCount = typeof s.participant_count === 'number'
                      ? s.participant_count
                      : (existing?.participantCount ?? 0)
                    sessionsById.set(s.id, {
                      ...(existing || {}),
                      ...s,
                      id: s.id,
                      roomId,
                      name,
                      title: name,
                      icon,
                      description,
                      participantCount,
                      canDelete: s.can_delete === true
                    })
                  }
                  // Prune sessions removed on the server for this room
                  for (const [id, existing] of sessionsById.entries()) {
                    if (existing.roomId === roomId && existing.serverBacked && !seenIds.has(id)) {
                      sessionsById.delete(id)
                    }
                  }
                  notify()
                }
              } catch {}
            }
            return Array.from(sessionsById.values()).filter((s) => !roomId || s.roomId === roomId)
          },

          async create(roomId, opts = {}) {
            const name = String(opts.name || opts.title || 'The Lounge').trim()
            const icon = opts.icon || 'headphones-round'
            const description = String(opts.description || '').trim()
            const type = opts.type || 'voice'
            const autoJoin = opts.autoJoin === true
            const fallbackId = `sess-${crypto.randomUUID().slice(0, 8)}`
            const token = getToken()
            let serverData = {}
            let serverBacked = false

            if (token && typeof globalThis.fetch === 'function') {
              try {
                const metaB64Url = await encodeMetadata(instanceContext, roomId, { name, icon, description })
                const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                  body: JSON.stringify({ extension_id: 'core.hangouts', session_type: type, metadata: metaB64Url })
                })
                if (res.ok) {
                  serverData = await res.json().catch(() => ({}))
                  serverBacked = true
                }
              } catch {}
            }

            const finalId = serverData.id ?? fallbackId
            const entry = {
              ...serverData,
              id: finalId,
              roomId,
              type,
              name,
              title: name,
              icon,
              description,
              participantCount: typeof serverData.participant_count === 'number' ? serverData.participant_count : 0,
              serverBacked,
              createdByMe: true,
              canDelete: true,
              createdAt: Date.now()
            }
            sessionsById.set(entry.id, entry)
            notify()

            if (autoJoin) {
              await api.join(roomId, entry.id)
            }
            return sessionsById.get(entry.id) ?? entry
          },

          /** Renames or re-describes a session (PATCH metadata). */
          async update(roomId, sessionId, opts = {}) {
            const existing = sessionsById.get(sessionId) ?? {}
            const name = String(opts.name ?? existing.name ?? 'The Lounge').trim()
            const icon = opts.icon ?? existing.icon ?? 'headphones-round'
            const description = String(opts.description ?? existing.description ?? '').trim()
            const token = getToken()
            let serverData = {}
            if (token && typeof globalThis.fetch === 'function') {
              try {
                const metaB64Url = await encodeMetadata(instanceContext, roomId, { name, icon, description })
                const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}`, {
                  method: 'PATCH',
                  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                  body: JSON.stringify({ metadata: metaB64Url })
                })
                if (res.ok) serverData = await res.json().catch(() => ({}))
              } catch {}
            }
            const entry = {
              ...existing,
              ...serverData,
              id: sessionId,
              roomId,
              name,
              title: name,
              icon,
              description
            }
            sessionsById.set(sessionId, entry)
            notify()
            return entry
          },

          async join(roomId, sessionId) {
            instanceContext.voiceEnhance.prime()
            if (joinedState && joinedState.sessionId !== sessionId) {
              await api.leave(joinedState.roomId, joinedState.sessionId)
            }

            const token = getToken()
            const clientId = await getClientId(token)

            joinedState = {
              sessionId,
              roomId,
              state: 'joining',
              micEnabled: true,
              cameraEnabled: false,
              speakerEnabled: true,
              noiseCancellation: instanceContext.voiceEnhance.isNoiseCancellationEnabled('sessions'),
              roster: [],
              mediaState: 'no-device',
              mediaError: null,
              consecutiveHeartbeatFailures: 0
            }
            notify()

            let serverData = {}
            if (token && typeof globalThis.fetch === 'function') {
              try {
                const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/join`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                  body: JSON.stringify({ client_id: clientId })
                })
                if (response.ok) serverData = await response.json().catch(() => ({}))
              } catch {}
            }

            const mediaRec = await startSessionMedia(instanceContext, roomId, sessionId, clientId, token)
            const roster = await fetchRoster(roomId, sessionId, token)

            joinedState = {
              sessionId,
              roomId,
              state: 'connected',
              micEnabled: true,
              cameraEnabled: false,
              speakerEnabled: true,
              noiseCancellation: mediaRec.noiseCancellation !== false,
              roster,
              mediaState: mediaRec.mediaState,
              mediaError: mediaRec.mediaError,
              consecutiveHeartbeatFailures: 0
            }

            const existing = sessionsById.get(sessionId)
            if (existing) {
              existing.participantCount = Math.max(1, roster.length)
              existing.mediaState = mediaRec.mediaState
              existing.mediaError = mediaRec.mediaError
            }
            notify()
            return { ...(existing ?? {}), mediaState: mediaRec.mediaState, roster, ...serverData }
          },

          async rejoin() {
            if (!joinedState) return null
            const { roomId, sessionId } = joinedState
            stopSessionMedia(sessionId)
            return api.join(roomId, sessionId)
          },

          async leave(roomId, sessionId) {
            if (typeof signalUnsub === 'function') signalUnsub()
            signalUnsub = null
            const targetId = sessionId ?? joinedState?.sessionId
            const targetRoom = roomId ?? joinedState?.roomId
            if (!targetId) return

            stopSessionMedia(targetId)
            const token = getToken()
            if (token && targetRoom && typeof globalThis.fetch === 'function') {
              try {
                const clientId = await getClientId(token)
                await fetch(`/api/v1/rooms/${encodeURIComponent(targetRoom)}/sessions/${encodeURIComponent(targetId)}/leave`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                  body: JSON.stringify({ client_id: clientId })
                })
              } catch {}
            }

            // Spec §15.9: clear roster completely on leave; keep persistent session in room list
            if (joinedState?.sessionId === targetId) {
              joinedState = null
            }
            const existing = sessionsById.get(targetId)
            if (existing) {
              existing.participantCount = Math.max(0, (existing.participantCount ?? 1) - 1)
            }
            notify()
          },

          async remove(roomId, sessionId) {
            const token = getToken()
            const existingForRemove = sessionsById.get(sessionId)
            const serverBacked = existingForRemove ? existingForRemove.serverBacked !== false : true
            let result = { ok: true, status: 0 }
            if (serverBacked && token && roomId && typeof globalThis.fetch === 'function') {
              try {
                const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}`, {
                  method: 'DELETE',
                  headers: { authorization: `Bearer ${token}` }
                })
                if (res.status === 404) {
                  // Already deleted elsewhere: treat as settled.
                  result = { ok: true, status: 404 }
                } else if (!res.ok) {
                  return { ok: false, status: res.status }
                } else {
                  result = { ok: true, status: res.status }
                }
              } catch {
                return { ok: false, status: 0 }
              }
            }
            if (joinedState?.sessionId === sessionId) {
              if (typeof signalUnsub === 'function') {
                signalUnsub()
                signalUnsub = null
              }
              stopSessionMedia(sessionId)
              joinedState = null
            }
            sessionsById.delete(sessionId)
            notify()
            return result
          },

          toggleMic() {
            if (!joinedState) return false
            joinedState.micEnabled = !joinedState.micEnabled
            const stream = api.localStream(joinedState.sessionId)
            if (stream && typeof stream.getAudioTracks === 'function') {
              for (const t of stream.getAudioTracks()) t.enabled = joinedState.micEnabled
            }
            notify()
            return joinedState.micEnabled
          },

          toggleCamera() {
            if (!joinedState) return false
            joinedState.cameraEnabled = !joinedState.cameraEnabled
            const stream = api.localStream(joinedState.sessionId)
            if (stream && typeof stream.getVideoTracks === 'function') {
              for (const t of stream.getVideoTracks()) t.enabled = joinedState.cameraEnabled
            }
            notify()
            return joinedState.cameraEnabled
          },

          toggleSpeaker() {
            if (!joinedState) return false
            joinedState.speakerEnabled = !joinedState.speakerEnabled
            notify()
            return joinedState.speakerEnabled
          },

          toggleNoiseCancellation() {
            if (!joinedState) return false
            const next = joinedState.noiseCancellation === false
            joinedState.noiseCancellation = next
            instanceContext.voiceEnhance.setNoiseCancellation('sessions', next)
            notify()
            return next
          },

          /**
           * Sends a session signal. When the room RMK and identity key are
           * available it uses the spec envelope (RMK-derived AES-GCM key,
           * Ed25519 signature) and posts the server's expected body;
           * otherwise it falls back to the legacy signed JSON envelope.
           */
          async sendSignal(roomId, sessionId, signalObj, ed25519PrivateKey, targetClientId = null) {
            const token = getToken()
            const clientId = await getClientId(token)
            let body = null

            try {
              const signaling = await createSignaler(instanceContext, roomId, sessionId, ed25519PrivateKey)
              if (signaling) {
                body = await signaling.signaler.seal({ roomId, sessionId, signal: signalObj, targetClientId })
              }
            } catch {}

            if (!body) {
              const envelope = await signSignalEnvelope(signalObj, ed25519PrivateKey)
              body = { ...envelope, sender_client_id: clientId }
            }

            if (typeof globalThis.fetch === 'function') {
              await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/signal`, {
                method: 'POST',
                headers: token
                  ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
                  : { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              })
            }
            return body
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
        }
        // Room-channel session events: deleting the joined session tears the
        // media down, created/updated sessions refresh their room.
        const handleSessionEvent = async (name, event) => {
          const action = interpretSessionEvent(
            { ...event, event: name },
            { joinedSessionId: joinedState?.sessionId ?? null }
          )
          if (action.kind === 'deleted') {
            if (action.joined) {
              if (typeof signalUnsub === 'function') signalUnsub()
              signalUnsub = null
              stopSessionMedia(action.sessionId)
              joinedState = null
            }
            sessionsById.delete(action.sessionId)
            notify()
          } else if (action.kind === 'refresh' && action.roomId) {
            await api.list(action.roomId)
          }
        }

        for (const name of [SOCKET_EVENTS.sessionCreated, SOCKET_EVENTS.sessionUpdated, SOCKET_EVENTS.sessionDeleted]) {
          instanceContext.socket.on(name, (event) => { void handleSessionEvent(name, event) })
        }

        return api
      }
    }
  }
})
