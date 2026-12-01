import { definePlugin } from 'coralite'

/** Level 3, position 24 — voice/video calls using shared TURN credentials and DTLS-SRTP WebRTC. */
export default definePlugin({
  name: 'call',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      active: () => null,
      incoming: () => null,
      history: () => [],
      localStream: () => null,
      remoteStreams: () => [],
      peerStates: () => ({}),
      preCallDraft: () => ({ roomId: 'general', roomName: 'General', mode: 'voice' })
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { acquireLocalMedia, createPeerManager } = await import('../lib/realtime/webrtc-media.js')
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const encodeEnvelope = (obj) => {
        const bytes = encoder.encode(JSON.stringify(obj))
        let bin = ''
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
        return btoa(bin)
      }
      const decodeEnvelope = (str) => {
        try {
          let b64 = String(str).replace(/-/g, '+').replace(/_/g, '/')
          while (b64.length % 4 !== 0) b64 += '='
          const bin = atob(b64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          return JSON.parse(decoder.decode(bytes))
        } catch {
          return null
        }
      }

      let active = null
      let incomingCall = null
      let preCallDraftState = { roomId: 'general', roomName: 'General', mode: 'voice' }
      let peerManager = null
      let signalUnsub = null
      const callHistory = []
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb(active)
      }

      const postSignal = async (roomId, callId, senderClientId, targetUserId, targetClientId, signalPayload) => {
        if (typeof globalThis.fetch !== 'function') return
        const token = globalThis.localStorage?.getItem?.('atoll_session_token')
        try {
          await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}/signal`, {
            method: 'POST',
            headers: token
              ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
              : { 'content-type': 'application/json' },
            body: JSON.stringify({
              sender_client_id: senderClientId,
              target_user_id: targetUserId,
              target_client_id: targetClientId,
              envelope: encodeEnvelope(signalPayload)
            })
          })
        } catch {}
      }

      return (instanceContext) => {
        const api = {
          active: () => active,
          incoming: () => incomingCall,
          history: () => [...callHistory],
          localStream: () => peerManager?.getLocalStream() ?? null,
          remoteStreams: () => peerManager?.getRemoteStreams() ?? [],
          peerStates: () => peerManager?.getPeerStates() ?? {},
          preCallDraft: () => ({ ...preCallDraftState }),
          setPreCallDraft(draft = {}) {
            preCallDraftState = {
              roomId: draft.roomId || 'general',
              roomName: draft.roomName || draft.roomId || 'General',
              mode: draft.mode === 'video' ? 'video' : 'voice'
            }
          },
          onChange(callback, signal) {
            listeners.add(callback)
            const unsub = () => listeners.delete(callback)
            signal?.addEventListener?.('abort', unsub, { once: true })
            return unsub
          },
          receiveIncoming(payload = {}) {
            incomingCall = {
              callId: payload.callId || `call-${crypto.randomUUID()}`,
              roomId: payload.roomId || 'general',
              roomName: payload.roomName || payload.roomId || 'General',
              callerName: payload.callerName || 'Caller',
              mode: payload.mode === 'video' ? 'video' : 'voice',
              receivedAt: Date.now()
            }
            notify()
            return incomingCall
          },
          async acceptIncoming() {
            if (!incomingCall) return null
            const pending = incomingCall
            incomingCall = null
            return api.start(pending.roomId, pending.mode, {
              callId: pending.callId,
              roomName: pending.roomName,
              callerName: pending.callerName,
              direction: 'incoming'
            })
          },
          declineIncoming({ reason = 'declined' } = {}) {
            if (!incomingCall) return null
            const declined = incomingCall
            incomingCall = null
            callHistory.unshift({
              callId: declined.callId,
              roomId: declined.roomId,
              roomName: declined.roomName,
              callerName: declined.callerName,
              mode: declined.mode,
              direction: 'incoming',
              status: reason === 'missed' ? 'missed' : 'declined',
              durationSec: 0,
              startedAt: declined.receivedAt,
              endedAt: Date.now()
            })
            notify()
            return declined
          },
          async start(roomId, mode = 'voice', opts = {}) {
            let turn = null
            try {
              turn = await instanceContext.turn?.credentials?.()
            } catch {}
            const iceServers = turn ? [{
              urls: turn.urls,
              username: turn.username,
              credential: turn.credential
            }] : []
            const token = globalThis.localStorage?.getItem?.('atoll_session_token')
            const callId = opts.callId || `call-${crypto.randomUUID()}`
            let serverData = {}
            let clientId = null

            if (typeof globalThis.fetch === 'function') {
              try {
                if (token) {
                  const devRes = await fetch('/api/v1/users/me/devices', {
                    headers: { authorization: `Bearer ${token}` }
                  })
                  if (devRes.ok) {
                    const devBody = await devRes.json().catch(() => ({}))
                    clientId = devBody.devices?.[0]?.client_id ?? null
                  }
                }
                clientId = clientId ?? crypto.randomUUID()
                const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}/join`, {
                  method: 'POST',
                  headers: token ? { 'content-type': 'application/json', authorization: `Bearer ${token}` } : { 'content-type': 'application/json' },
                  body: JSON.stringify({ client_id: clientId, mode, ice_servers: iceServers })
                })
                if (response.ok) {
                  serverData = await response.json().catch(() => ({}))
                } else if (token) {
                  throw new Error(`Call start failed with ${response.status}`)
                }
              } catch (err) {
                if (token) throw err
              }
            }
            clientId = clientId ?? crypto.randomUUID()

            // Tear down any previous call media cleanly
            signalUnsub?.()
            signalUnsub = null
            peerManager?.closeAll()
            peerManager = null

            const initialMuted = Boolean(opts.muted ?? false)
            const initialVideo = opts.videoEnabled !== undefined ? Boolean(opts.videoEnabled) : mode === 'video'
            const initialSpeaker = opts.speakerOn !== undefined ? Boolean(opts.speakerOn) : true

            const media = await acquireLocalMedia({ audio: true, video: initialVideo })
            const activeCallId = serverData.call_id ?? callId

            peerManager = createPeerManager({
              iceServers,
              localStream: media.stream,
              onSignalOut: (peerKey, payload) => {
                const [targetUserId, targetClientId = 'default'] = String(peerKey).split(':')
                void postSignal(roomId, activeCallId, clientId, targetUserId, targetClientId, payload)
              },
              onRemoteStream: () => notify(),
              onPeerState: () => notify()
            })

            if (initialMuted) peerManager.setAudioMuted(true)
            if (!initialVideo) peerManager.setVideoEnabled(false)

            if (typeof instanceContext.socket?.on === 'function') {
              const unsub = instanceContext.socket.on('call.signal', async (event) => {
                if (!active || !peerManager) return
                if (event?.call_id && event.call_id !== active.callId && event.call_id !== active.call_id) return
                const decoded = typeof event?.envelope === 'string'
                  ? decodeEnvelope(event.envelope)
                  : event?.envelope
                if (!decoded) return
                const peerKey = `${event.sender_user_id ?? 'peer'}:${event.sender_client_id ?? 'default'}`
                await peerManager.handleSignal(peerKey, decoded, { polite: true })
              })
              if (typeof unsub === 'function') signalUnsub = unsub
            }

            active = {
              ...serverData,
              callId,
              roomId,
              roomName: opts.roomName || roomId,
              callerName: opts.callerName || opts.roomName || roomId,
              direction: opts.direction || 'outgoing',
              clientId,
              mode,
              muted: initialMuted,
              videoEnabled: initialVideo,
              speakerOn: initialSpeaker,
              minimized: false,
              mediaState: media.mediaState,
              mediaError: media.error,
              startedAt: Date.now()
            }
            callHistory.unshift({ ...active, status: 'active', durationSec: 0 })
            notify()
            return active
          },
          async connectPeer(targetUserId, targetClientId = 'default', opts = {}) {
            if (!peerManager) return null
            return peerManager.connectPeer(`${targetUserId}:${targetClientId}`, opts)
          },
          async signalPeer(targetUserId, targetClientId, signalPayload) {
            if (!active) return
            await postSignal(active.roomId, active.call_id ?? active.callId, active.clientId, targetUserId, targetClientId, signalPayload)
          },
          toggleMute() {
            if (!active) return false
            active = { ...active, muted: !active.muted }
            peerManager?.setAudioMuted(active.muted)
            notify()
            return active.muted
          },
          toggleVideo() {
            if (!active) return false
            active = { ...active, videoEnabled: !active.videoEnabled }
            peerManager?.setVideoEnabled(active.videoEnabled)
            notify()
            return active.videoEnabled
          },
          toggleSpeaker() {
            if (!active) return false
            active = { ...active, speakerOn: !active.speakerOn }
            notify()
            return active.speakerOn
          },
          setMinimized(minimized) {
            if (!active) return false
            active = { ...active, minimized: Boolean(minimized) }
            notify()
            return active.minimized
          },
          async end() {
            if (!active) return
            const ended = active
            signalUnsub?.()
            signalUnsub = null
            peerManager?.closeAll()
            peerManager = null

            const token = globalThis.localStorage?.getItem?.('atoll_session_token')
            if (typeof globalThis.fetch === 'function') {
              try {
                await fetch(`/api/v1/rooms/${encodeURIComponent(ended.roomId)}/calls/${encodeURIComponent(ended.callId)}/end`, {
                  method: 'POST',
                  headers: token ? { authorization: `Bearer ${token}` } : {}
                })
              } catch {}
            }
            const endedAt = Date.now()
            const durationSec = Math.max(0, Math.round((endedAt - (ended.startedAt ?? endedAt)) / 1000))
            const idx = callHistory.findIndex((c) => c.callId === ended.callId)
            if (idx !== -1) {
              callHistory[idx] = { ...callHistory[idx], status: 'ended', endedAt, durationSec }
            }
            active = null
            notify()
          }
        }
        return api
      }
    }
  }
})
