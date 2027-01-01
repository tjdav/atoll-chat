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
      historyReady: async () => {},
      loadServerHistory: async () => [],
      loadAllServerHistory: async () => [],
      preCallDraft: () => ({ roomId: 'general', roomName: 'General', mode: 'voice' })
    })
  },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const { createRingtoneController } = await import('../lib/calls/ringtone-controller.js')
      const { getClientId } = await import('../lib/auth/client-id.js')
      const { acquireLocalMedia, canSwitchCamera, createPeerManager } = await import('../lib/realtime/webrtc-media.js')
      const { createCallKeyExchange, isKeyHolder } = await import('../lib/crypto/call-key-exchange.js')
      const { placeholderName } = await import('../lib/chat/room-members.js')
      const { setNativeSpeaker, resetNativeCallAudio } = await import('../lib/calls/audio-output.js')
      const {
        createNativeCallMediaTransport,
        nativeCallMediaAvailable,
        nativeCallMediaEnabled,
        nativeGigaEdgeEnabled
      } = await import('../lib/calls/native-call-media.js')
      const { unlockCallAudio, resetCallAudio } = await import('../lib/calls/call-audio.js')
      const { encryptNotificationPreview } = await import('../lib/notifications/preview.js')
      const { getActiveInstance } = await import('../lib/instance.js')
      const {
        CALL_HISTORY_LIMIT,
        callHistoryMetaKey,
        mergeCallHistory,
        parseCallHistory,
        serializeCallHistory
      } = await import('../lib/calls/history.js')
      const {
        configureNativeCallUI,
        consumeNativeCallAction,
        consumeNativeCallDismissals,
        dismissNativeIncomingCall,
        onNativeCallAction,
        setNativeCallPreferences,
        startNativeIncomingRingtone,
        startNativeOutgoingRingtone,
        stopNativeIncomingRingtone,
        stopNativeOutgoingRingtone
      } = await import('../lib/calls/call-ui.js')
      const {
        detectCallPlatform,
        fallbackRingtoneSound,
        normalizeRingtoneSound,
        playWebRingback,
        playWebRingtone,
        stopWebRingtone
      } = await import('../lib/calls/ringtone.js')
      const { bytesToBase64Url, fromBase64Url } = await import('../lib/c2sp.js')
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
      let preCallDraftState = { roomId: null, roomName: null, mode: 'voice' }
      let peerManager = null
      let voiceHandle = null
      let signalUnsub = null
      let sendLeaveSignal = null
      let sendVideoStateTo = null
      let broadcastVideoState = null
      let distributeCallKey = null
      // Shared across every API instance produced from this plugin context:
      // the socket listener and UI surfaces must stop the same ringtone media.
      let ringtoneController = null
      let previewController = null
      let ringbackController = null
      let ringbackActive = false
      let ringbackPoll = null
      let ringbackTimeout = null
      const callHistory = []
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb(active)
      }

      const syncVoiceReferences = () => {
        if (!voiceHandle) return
        const streams = peerManager?.getRemoteStreams?.() ?? []
        voiceHandle.setReferences(streams.map((entry) => entry?.stream).filter(Boolean))
      }

      const disposeVoiceHandle = () => {
        if (!voiceHandle) return
        const handle = voiceHandle
        voiceHandle = null
        handle.dispose()
      }

      const applyCallSpeaker = async (speakerOn) => {
        if (peerManager?.native === true && typeof peerManager.setSpeaker === 'function') {
          await peerManager.setSpeaker(speakerOn !== false)
          return
        }
        await setNativeSpeaker(speakerOn !== false)
      }

      const promoteActiveToVideo = () => {
        if (active && active.mode !== 'video') active = { ...active, mode: 'video' }
      }

      const leaveFailedCall = async ({ roomId, callId, clientId, incoming = false, mode = 'voice' }) => {
        const token = getSessionToken()
        if (!token || !roomId || !callId || typeof globalThis.fetch !== 'function') return
        const base = `/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}`
        const headers = { authorization: `Bearer ${token}` }
        if (!incoming) {
          try {
            const ended = await fetch(`${base}/end?mode=${encodeURIComponent(mode === 'video' ? 'video' : 'voice')}`, { method: 'POST', headers })
            if (ended.ok) return
          } catch {}
        }
        try {
          await fetch(`${base}/leave`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ client_id: clientId, mode: mode === 'video' ? 'video' : 'voice' })
          })
        } catch {}
      }

      const postSignal = async (roomId, callId, senderClientId, targetUserId, targetClientId, signalPayload) => {
        if (typeof globalThis.fetch !== 'function') return
        const token = getSessionToken()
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
              envelope: typeof signalPayload === 'string' ? signalPayload : encodeEnvelope(signalPayload)
            })
          })
        } catch {}
      }

      return (instanceContext) => {
        const getMyUserId = () => instanceContext.auth.session()?.user_id ?? 'local'
        const historyMetaKey = callHistoryMetaKey(getActiveInstance() || globalThis.location?.origin || 'default')
        const historyUserId = () => instanceContext.auth.session()?.user_id ?? '__anon__'
        let historyLoadPromise = null
        let historyWriteChain = Promise.resolve()

        const loadPersistedHistory = async () => {
          let raw = null
          try {
            const sqlite = await instanceContext.storage.openSqlite(historyUserId())
            raw = await sqlite.meta.get(historyMetaKey)
          } catch (error) {
            console.warn('[calls] Could not load call history', error)
            return { changed: false, recovered: false }
          }
          const parsed = parseCallHistory(raw, { limit: CALL_HISTORY_LIMIT, recoverActive: true })
          if (parsed.entries.length === 0) {
            return { changed: false, recovered: parsed.recovered }
          }
          const currentIds = new Set(callHistory.map((entry) => entry.callId))
          const incoming = parsed.entries.filter((entry) => !currentIds.has(entry.callId))
          if (incoming.length === 0) {
            return { changed: false, recovered: parsed.recovered }
          }
          const merged = mergeCallHistory(callHistory, incoming, { limit: CALL_HISTORY_LIMIT })
          callHistory.length = 0
          callHistory.push(...merged)
          return { changed: true, recovered: parsed.recovered }
        }

        const ensureHistoryLoaded = () => {
          if (!historyLoadPromise) {
            historyLoadPromise = loadPersistedHistory().then((result) => {
              if (result.changed) notify()
              if (result.recovered) void persistHistory()
              return result
            })
          }
          return historyLoadPromise
        }

        const persistHistory = () => {
          historyWriteChain = historyWriteChain.then(async () => {
            await ensureHistoryLoaded()
            try {
              const sqlite = await instanceContext.storage.openSqlite(historyUserId())
              await sqlite.meta.set(
                historyMetaKey,
                serializeCallHistory(callHistory, { limit: CALL_HISTORY_LIMIT })
              )
            } catch (error) {
              console.warn('[calls] Could not save call history', error)
            }
          }).catch((error) => {
            console.warn('[calls] Could not queue call history save', error)
          })
          return historyWriteChain
        }

        const historyReady = () => ensureHistoryLoaded().then(() => historyWriteChain)
        const trimHistory = () => {
          if (callHistory.length > CALL_HISTORY_LIMIT) callHistory.length = CALL_HISTORY_LIMIT
        }

        // User preferences (settings UI) drive the initial draft and ringtone.
        const defaultMode = instanceContext.preferences.get('app:defaultCallMode')
        if (defaultMode === 'video' || defaultMode === 'voice') {
          preCallDraftState = { ...preCallDraftState, mode: defaultMode }
        }
        instanceContext.voiceEnhance.subscribe('calls', (enabled) => {
          if (!active || active.noiseCancellation === enabled) return
          active = { ...active, noiseCancellation: enabled }
          notify()
        })
        instanceContext.voiceEnhance.subscribeEcho('calls', (enabled) => {
          if (!active) return
          if (active.echoCancellation === enabled) return
          active = { ...active, echoCancellation: enabled }
          if (peerManager?.native === true && typeof peerManager.setEchoCancellation === 'function') {
            void peerManager.setEchoCancellation(enabled)
          }
          notify()
        })

        const defaultRoomName = () => instanceContext.i18n.t('calls.room') || 'Room'

        /** Resolves a room's decrypted name, preferring the cached display name. */
        const resolveRoomName = async (roomId, fallback = null, { refresh = true } = {}) => {
          let roomName = fallback && fallback !== roomId ? fallback : defaultRoomName()
          try {
            const cached = await instanceContext.chat.cachedRoomName(roomId)
            if (cached) return cached
          } catch {}
          if (!refresh) return roomName
          try {
            let metadata = await instanceContext.chat.roomMetadata(roomId)
            if (!metadata?.name) metadata = await instanceContext.chat.refreshRoomMetadata(roomId)
            if (metadata) {
              const resolved = await Promise.resolve(
                instanceContext.chat.roomTitle(roomId, metadata)
              ).catch(() => null)
              if (resolved) roomName = resolved
              else if (metadata.name) roomName = metadata.name
            }
          } catch {}
          return roomName
        }

        /**
         * Resolves the decrypted room name and the caller's locally learned
         * name for an incoming call. The server never knows either, so it can
         * only send the raw ids. Incoming rings never unlock the encrypted
         * vault just to refresh a room name, so they cannot pop a biometric
         * prompt over the ringing screen.
         */
        const resolveIncomingNames = async (callId, roomId, initiatorId, fallback = {}) => {
          let roomName = await resolveRoomName(roomId, fallback.roomName || null, { refresh: false })
          let callerName = fallback.callerName || (initiatorId ? placeholderName(initiatorId) : 'Caller')
          if (initiatorId && initiatorId !== getMyUserId()) {
            try {
              const nicknames = await instanceContext.chat.listNicknames(roomId) ?? []
              const nickname = nicknames.find?.((row) => row?.user_id === initiatorId)?.nickname
              const peerNames = await instanceContext.chat.listPeerNames() ?? {}
              const resolvedCaller = String(nickname ?? '').trim() || String(peerNames?.[initiatorId] ?? '').trim()
              if (resolvedCaller) callerName = resolvedCaller
            } catch {}
            if (!callerName || callerName === initiatorId) callerName = placeholderName(initiatorId)
          }
          const names = { roomName, callerName }
          let changed = false
          if (incomingCall?.callId === callId) {
            incomingCall = { ...incomingCall, ...names }
            changed = true
          }
          if (active?.callId === callId) {
            active = { ...active, ...names }
            changed = true
          }
          let historyChanged = false
          const idx = callHistory.findIndex((entry) => entry.callId === callId)
          if (idx !== -1) {
            const entry = callHistory[idx]
            if (entry.roomName !== roomName || entry.callerName !== callerName) {
              callHistory[idx] = { ...entry, ...names }
              changed = true
              historyChanged = true
            }
          }
          if (historyChanged) void persistHistory()
          if (changed) notify()
        }

        const currentPlatform = () => detectCallPlatform()
        const selectedRingtoneSound = () => normalizeRingtoneSound(
          instanceContext.preferences.get('app:ringtoneSound'),
          currentPlatform()
        )

        const ensureRingtoneControllers = () => {
          if (!ringtoneController) {
            ringtoneController = createRingtoneController({
              startNative: startNativeIncomingRingtone,
              stopNative: stopNativeIncomingRingtone,
              playWeb: playWebRingtone,
              stopWeb: stopWebRingtone
            })
          }
          if (!previewController) {
            previewController = createRingtoneController({
              startNative: startNativeIncomingRingtone,
              stopNative: stopNativeIncomingRingtone,
              playWeb: playWebRingtone,
              stopWeb: stopWebRingtone
            })
          }
        }

        const stopPreview = () => {
          ensureRingtoneControllers()
          return previewController.stop()
        }

        const stopRingtone = () => {
          ensureRingtoneControllers()
          return ringtoneController.stop()
        }

        const startRingtone = () => {
          ensureRingtoneControllers()
          const sound = selectedRingtoneSound()
          const enabled = instanceContext.preferences.get('app:ringtoneEnabled') !== false
          void ringtoneController.start({ sound, preview: false, enabled, loop: true })
        }

        const ensureRingbackController = () => {
          if (!ringbackController) {
            ringbackController = createRingtoneController({
              startNative: startNativeOutgoingRingtone,
              stopNative: stopNativeOutgoingRingtone,
              playWeb: playWebRingback,
              stopWeb: stopWebRingtone
            })
          }
        }

        const clearRingbackTimers = () => {
          if (ringbackPoll) {
            clearTimeout(ringbackPoll)
            ringbackPoll = null
          }
          if (ringbackTimeout) {
            clearTimeout(ringbackTimeout)
            ringbackTimeout = null
          }
        }

        const stopRingback = () => {
          if (!ringbackActive) {
            clearRingbackTimers()
            return Promise.resolve()
          }
          ringbackActive = false
          clearRingbackTimers()
          if (!ringbackController) return Promise.resolve()
          return ringbackController.stop()
        }

        const ringbackPeerConnected = async () => {
          if (!peerManager) return false
          if (peerManager.native === true) {
            try {
              const state = await peerManager.getState?.()
              return Number(state?.participants) > 0
            } catch {
              return false
            }
          }
          if ((peerManager.getRemoteStreams?.().length ?? 0) > 0) return true
          const states = peerManager.getPeerStates?.() ?? {}
          return Object.entries(states).some(([key, value]) => key !== 'self' && value === 'connected')
        }

        const scheduleRingbackCheck = () => {
          if (ringbackPoll) clearTimeout(ringbackPoll)
          ringbackPoll = setTimeout(async () => {
            ringbackPoll = null
            if (!ringbackActive) return
            if (!active) {
              void stopRingback()
              return
            }
            if (await ringbackPeerConnected()) {
              void stopRingback()
              return
            }
            if (ringbackActive) scheduleRingbackCheck()
          }, 400)
          ringbackPoll?.unref?.()
        }

        const startRingback = () => {
          ensureRingbackController()
          ringbackActive = true
          clearRingbackTimers()
          const enabled = instanceContext.preferences.get('app:ringtoneEnabled') !== false
          void ringbackController.start({ sound: 'ringback', preview: false, enabled, loop: true })
          ringbackTimeout = setTimeout(() => {
            ringbackTimeout = null
            void stopRingback()
          }, 35_000)
          ringbackTimeout?.unref?.()
          scheduleRingbackCheck()
        }

        const previewRingtone = (soundValue = selectedRingtoneSound()) => {
          ensureRingtoneControllers()
          const platform = currentPlatform()
          const sound = normalizeRingtoneSound(soundValue, platform)
          return previewController.start({ sound, preview: true, enabled: true, loop: false })
        }

        const clearIncomingCall = (callId) => {
          if (!callId || incomingCall?.callId !== callId) return false
          incomingCall = null
          stopRingtone()
          stopPreview()
          void dismissNativeIncomingCall(callId)
          notify()
          return true
        }

        const fetchServerRoomHistory = async (roomId, fallbackRoomName = null) => {
          const token = getSessionToken()
          if (!token || !roomId || typeof globalThis.fetch !== 'function') {
            return { entries: [], roomName: null }
          }
          const localName = callHistory.find((entry) => entry?.roomId === roomId && entry.roomName)?.roomName ?? null
          const roomName = await resolveRoomName(roomId, localName || fallbackRoomName)
          let entries = []
          try {
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls`, {
              headers: { authorization: `Bearer ${token}` }
            })
            if (res.ok) {
              const body = await res.json().catch(() => [])
              entries = (Array.isArray(body) ? body : []).map((row) => {
                const startedAt = Date.parse(row.started_at ?? '') || null
                const endedAt = row.ended_at ? Date.parse(row.ended_at) : null
                return {
                  callId: row.call_id,
                  roomId: row.room_id,
                  roomName,
                  mode: row.mode === 'video' ? 'video' : 'voice',
                  direction: row.initiator_id === getMyUserId() ? 'outgoing' : 'incoming',
                  status: row.active ? 'active' : 'ended',
                  durationSec: startedAt && endedAt ? Math.max(0, Math.round((endedAt - startedAt) / 1000)) : 0,
                  startedAt,
                  endedAt,
                  fromServer: true
                }
              })
            }
          } catch (error) {
            console.warn('[calls] Could not load room call history', error)
          }
          return { entries, roomName }
        }

        const api = {
          active: () => active,
          incoming: () => incomingCall,
          history: () => [...callHistory],
          historyReady,
          previewRingtone,
          stopRingtonePreview: stopPreview,

          /**
           * Fetches and merges one room's server-side call history into the
           * persistent local list.
           */
          async loadServerHistory(roomId) {
            const token = getSessionToken()
            if (!token || !roomId || typeof globalThis.fetch !== 'function') return []
            // The route id can be a call id: only known rooms have history.
            const userId = instanceContext.auth.session()?.user_id
            let sqlite = null
            try {
              sqlite = userId ? await instanceContext.storage.openSqlite(userId) : null
            } catch (error) {
              console.warn('[calls] Could not open storage for call history', error)
              return []
            }
            let room = null
            try {
              room = await sqlite?.repos?.rooms?.get?.(roomId) ?? null
            } catch (error) {
              console.warn('[calls] Could not read room for call history', error)
              return []
            }
            if (!room) return []
            await ensureHistoryLoaded()
            const { entries } = await fetchServerRoomHistory(roomId, room?.name ?? null)
            if (entries.length === 0) return entries
            const merged = mergeCallHistory(callHistory, entries, { limit: CALL_HISTORY_LIMIT })
            callHistory.length = 0
            callHistory.push(...merged)
            void persistHistory()
            notify()
            return entries
          },

          /**
           * Refreshes server history for every room currently in the user's
           * room list and merges it with persistent local history.
           */
          async loadAllServerHistory({ concurrency = 4 } = {}) {
            const token = getSessionToken()
            if (!token || typeof globalThis.fetch !== 'function') return []
            await ensureHistoryLoaded()
            let roomsRaw = []
            try {
              roomsRaw = await instanceContext.chat.listRooms()
            } catch (error) {
              console.warn('[calls] Could not list rooms for call history', error)
              return []
            }
            const list = Array.isArray(roomsRaw)
              ? roomsRaw
              : (Array.isArray(roomsRaw?.rooms) ? roomsRaw.rooms : [])
            const rooms = []
            const seenRooms = new Set()
            for (const room of list) {
              const id = String(room?.id ?? room?.room_id ?? '')
              if (!id || seenRooms.has(id)) continue
              seenRooms.add(id)
              rooms.push({ id, name: room?.name ?? room?.room_name ?? null })
            }
            if (rooms.length === 0) return []
            const fetched = []
            const resolvedNames = new Map()
            const workerCount = Math.min(rooms.length, Math.max(1, Math.min(8, Math.floor(Number(concurrency) || 4))))
            let nextIndex = 0
            const worker = async () => {
              while (nextIndex < rooms.length) {
                const room = rooms[nextIndex++]
                const result = await fetchServerRoomHistory(room.id, room.name)
                if (result.entries.length > 0) fetched.push(...result.entries)
                if (result.roomName) resolvedNames.set(room.id, result.roomName)
              }
            }
            await Promise.all(Array.from({ length: workerCount }, () => worker()))
            await ensureHistoryLoaded()
            let changed = false
            if (fetched.length > 0) {
              const merged = mergeCallHistory(callHistory, fetched, { limit: CALL_HISTORY_LIMIT })
              callHistory.length = 0
              callHistory.push(...merged)
              changed = true
            }
            if (resolvedNames.size > 0) {
              for (const entry of callHistory) {
                const name = resolvedNames.get(entry.roomId)
                if (name && name !== entry.roomName) {
                  entry.roomName = name
                  changed = true
                }
              }
            }
            if (changed) {
              void persistHistory()
              notify()
            }
            return fetched
          },
          localStream: () => peerManager?.getLocalStream() ?? null,
          remoteStreams: () => peerManager?.getRemoteStreams() ?? [],
          peerStates: () => peerManager?.getPeerStates() ?? {},
          preCallDraft: () => ({ ...preCallDraftState }),
          setPreCallDraft(draft = {}) {
            preCallDraftState = {
              roomId: draft.roomId || null,
              roomName: draft.roomName || draft.roomId || null,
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
            if (active) return null
            const memberCount = Number(payload.roomMemberCount ?? payload.room_member_count)
            incomingCall = {
              callId: payload.callId || `call-${crypto.randomUUID()}`,
              roomId: payload.roomId || 'general',
              roomName: payload.roomName || payload.roomId || 'General',
              callerName: payload.callerName || 'Caller',
              callerUserId: payload.callerUserId || payload.callerId || null,
              mode: payload.mode === 'video' ? 'video' : 'voice',
              roomMemberCount: Number.isFinite(memberCount) && memberCount > 0 ? Math.round(memberCount) : 0,
              receivedAt: Date.now()
            }
            // Clear any stale communication-mode route before the ringtone
            // starts; otherwise STREAM_RING can be routed to the earpiece and
            // the incoming ringtone becomes inaudible.
            const ringtoneCallId = incomingCall.callId
            void Promise.resolve(resetNativeCallAudio()).catch(() => false).then(() => {
              if (!incomingCall || incomingCall.callId !== ringtoneCallId) return
              startRingtone()
            })
            if (instanceContext.router.getRoute().overlay !== 'call-incoming') {
              instanceContext.router.present({ route: 'call-incoming', id: incomingCall.roomId })
            }
            notify()
            return incomingCall
          },
          async acceptIncoming() {
            if (!incomingCall) return null
            const pending = incomingCall
            incomingCall = null
            stopRingtone()
            void dismissNativeIncomingCall(pending.callId)
            try {
              return await api.start(pending.roomId, pending.mode, {
                callId: pending.callId,
                roomName: pending.roomName,
                callerName: pending.callerName,
                callerUserId: pending.callerUserId,
                direction: 'incoming'
              })
            } catch (error) {
              if (!active && !incomingCall) {
                incomingCall = { ...pending }
                notify()
                startRingtone()
              }
              throw error
            }
          },
          declineIncoming({ reason = 'declined' } = {}) {
            if (!incomingCall) return null
            const declined = incomingCall
            incomingCall = null
            stopRingtone()
            void dismissNativeIncomingCall(declined.callId)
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
            trimHistory()
            void persistHistory()
            notify()
            return declined
          },
          async start(roomId, mode = 'voice', opts = {}) {
            instanceContext.voiceEnhance.prime()
            if (active) resetCallAudio()
            unlockCallAudio()
            incomingCall = null
            stopRingtone()
            stopPreview()
            void stopRingback()
            let turn = null
            try {
              const capabilities = await instanceContext.capabilities.get()
              if (capabilities?.call_backend !== 'livekit') {
                turn = await instanceContext.turn.credentials()
              }
            } catch {}
            const iceServers = turn ? [{
              urls: turn.urls,
              username: turn.username,
              credential: turn.credential
            }] : []
            const token = getSessionToken()
            const callId = opts.callId || `call-${crypto.randomUUID()}`
            let serverData = {}
            const clientId = getClientId()
            let callPreviews = {}

            if (opts.direction !== 'incoming' && token && typeof globalThis.fetch === 'function') {
              try {
                const keysRes = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/notification-preview-keys`, {
                  headers: { authorization: `Bearer ${token}` }
                })
                if (keysRes.ok) {
                  const keyBody = await keysRes.json().catch(() => ({}))
                  const entries = Array.isArray(keyBody.keys) ? keyBody.keys : []
                  const expiresAt = new Date(Date.now() + 45_000).toISOString()
                  const callerName = opts.callerName || instanceContext.auth.session()?.displayName || placeholderName(getMyUserId())
                  const roomName = opts.roomName || await resolveRoomName(roomId)
                  await Promise.all(entries.map(async (entry) => {
                    if (!entry?.subscription_id || !entry?.public_key) return
                    try {
                      callPreviews[entry.subscription_id] = await encryptNotificationPreview(
                        entry.public_key,
                        { v: 2, kind: 'call', callId, mode, callerName, roomName, expiresAt },
                        { kind: 'call', subscriptionId: entry.subscription_id, targetId: callId, roomId, mode }
                      )
                    } catch {}
                  }))
                }
              } catch {}
            }

            let serverJoined = false
            if (typeof globalThis.fetch === 'function') {
              try {
                const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}/join`, {
                  method: 'POST',
                  headers: token ? { 'content-type': 'application/json', authorization: `Bearer ${token}` } : { 'content-type': 'application/json' },
                  body: JSON.stringify({ client_id: clientId, mode, ice_servers: iceServers, call_previews: callPreviews })
                })
                if (response.ok) {
                  serverData = await response.json().catch(() => ({}))
                  serverJoined = true
                } else if (token) {
                  throw new Error(`Call start failed with ${response.status}`)
                }
              } catch (err) {
                if (token) throw err
              }
            }
            // Tear down any previous call media cleanly
            signalUnsub?.()
            signalUnsub = null
            sendLeaveSignal = null
            sendVideoStateTo = null
            broadcastVideoState = null
            distributeCallKey = null
            peerManager?.closeAll()
            peerManager = null
            disposeVoiceHandle()

            const initialMuted = Boolean(opts.muted ?? false)
            const initialVideo = opts.videoEnabled !== undefined ? Boolean(opts.videoEnabled) : mode === 'video'
            // Default to the system route (earpiece/headset); speaker is opt-in.
            const initialSpeaker = opts.speakerOn !== undefined ? Boolean(opts.speakerOn) : false

            // The server answers with the backend for this call. LiveKit
            // handles media and signaling; the server keeps call lifecycle,
            // ringing and occupancy.
            const livekitJoin = serverData.backend === 'livekit' && serverData.livekit ? serverData.livekit : null
            let usingNativeCallMedia = Boolean(livekitJoin) &&
              !initialVideo &&
              mode !== 'video' &&
              nativeCallMediaEnabled() &&
              await nativeCallMediaAvailable()
            const initialNoiseCancellation = instanceContext.voiceEnhance.isNoiseCancellationEnabled('calls') !== false
            const initialEchoCancellation = instanceContext.voiceEnhance.isEchoCancellationEnabled('calls') !== false
            const acquireWebCallMedia = () => instanceContext.voiceEnhance.acquire({
              scope: 'calls',
              audio: true,
              video: initialVideo,
              noiseCancellation: initialNoiseCancellation,
              echoCancellation: initialEchoCancellation
            })
            let media = usingNativeCallMedia
              ? {
                  stream: null,
                  mediaState: 'live',
                  error: null,
                  noiseCancellation: initialNoiseCancellation,
                  echoCancellation: initialEchoCancellation,
                  usesAudioContext: false,
                  setNoiseCancellation: async () => true,
                  setEchoCancellation: async () => true,
                  setReferences () {},
                  dispose () {}
                }
              : await acquireWebCallMedia()
            voiceHandle = media
            let canFlip = usingNativeCallMedia ? false : await canSwitchCamera({ localStream: media.stream })
            const activeCallId = serverData.call_id ?? callId

            const myUserId = getMyUserId()
            const participantIds = new Set(Array.isArray(serverData.participants) ? serverData.participants : [])
            participantIds.add(myUserId)
            const clientIdsByUser = new Map()
            if (Array.isArray(serverData.participant_clients)) {
              for (const entry of serverData.participant_clients) {
                if (!entry?.user_id) continue
                const ids = Array.isArray(entry.client_ids) ? entry.client_ids.filter(Boolean) : []
                if (!ids.length) continue
                const set = clientIdsByUser.get(entry.user_id) ?? new Set()
                for (const id of ids) set.add(id)
                clientIdsByUser.set(entry.user_id, set)
              }
            }
            const ownClientIds = clientIdsByUser.get(myUserId) ?? new Set()
            ownClientIds.add(clientId)
            clientIdsByUser.set(myUserId, ownClientIds)

            let exchange = null
            const pendingOutgoing = []
            const pendingIncoming = []
            const ephemeralSentTo = new Set()
            let sendSignal = null
            let sendEphemeral = null

            if (livekitJoin) {
              const connectLiveKit = async () => {
                if (usingNativeCallMedia) {
                  peerManager = createNativeCallMediaTransport({
                    muted: initialMuted,
                    speakerOn: initialSpeaker,
                    useGigaEdge: nativeGigaEdgeEnabled(),
                    noiseCancellation: initialNoiseCancellation,
                    echoCancellation: initialEchoCancellation,
                    onPeerState: () => {
                      syncVoiceReferences()
                      notify()
                    }
                  })
                } else {
                  const { Room } = await import('livekit-client')
                  const { createLiveKitTransport } = await import('../lib/calls/livekit-transport.js')
                  peerManager = createLiveKitTransport({
                    room: new Room(),
                    localStream: media.stream,
                    onRemoteStream: (_peerKey, stream) => {
                      syncVoiceReferences()
                      if (stream?.getVideoTracks?.().length) promoteActiveToVideo()
                      notify()
                    },
                    onPeerState: () => {
                      syncVoiceReferences()
                      notify()
                    }
                  })
                }
                await peerManager.connect(livekitJoin.url, livekitJoin.token)
              }
              let connectError = null
              try {
                await connectLiveKit()
              } catch (error) {
                connectError = error
              }
              if (connectError && usingNativeCallMedia) {
                try { peerManager?.closeAll?.() } catch {}
                peerManager = null
                disposeVoiceHandle()
                usingNativeCallMedia = false
                try {
                  media = await acquireWebCallMedia()
                  voiceHandle = media
                  canFlip = await canSwitchCamera({ localStream: media.stream })
                  connectError = null
                  await connectLiveKit()
                } catch (fallbackError) {
                  connectError = fallbackError
                }
              }
              if (connectError) {
                try { peerManager?.closeAll?.() } catch {}
                peerManager = null
                resetCallAudio()
                for (const track of media.stream?.getTracks?.() ?? []) {
                  try { track.stop?.() } catch {}
                }
                disposeVoiceHandle()
                if (serverJoined) {
                  await leaveFailedCall({
                    roomId,
                    callId: activeCallId,
                    clientId,
                    incoming: opts.direction === 'incoming',
                    mode
                  })
                }
                throw connectError
              }
            } else {
              exchange = createCallKeyExchange({ userId: myUserId, callId: activeCallId })
              if (isKeyHolder([...participantIds]) === myUserId) exchange.generateCallKey()

              sendSignal = async (targetUserId, targetClientId, payload) => {
                if (!targetClientId) return
                if (exchange.callKey()) {
                  const sealed = await exchange.seal(payload, targetUserId).catch(() => null)
                  if (sealed) {
                    await postSignal(roomId, activeCallId, clientId, targetUserId, targetClientId, sealed)
                    return
                  }
                }
                await postSignal(roomId, activeCallId, clientId, targetUserId, targetClientId, payload)
              }
              sendEphemeral = async (targetUserId, targetClientId) => {
                if (!targetUserId || !targetClientId) return
                await postSignal(roomId, activeCallId, clientId, targetUserId, targetClientId, {
                  signal_type: 'ephemeral_key',
                  payload: { key: bytesToBase64Url(exchange.ephemeralPublicKey) }
                })
              }
              sendLeaveSignal = async () => {
                if (!sendSignal) return
                for (const [targetUserId, ids] of clientIdsByUser.entries()) {
                  if (targetUserId === myUserId) continue
                  for (const targetClientId of ids) {
                    await sendSignal(targetUserId, targetClientId, {
                      signal_type: 'leave',
                      payload: {}
                    })
                  }
                }
              }
              sendVideoStateTo = async (targetUserId, targetClientId, videoEnabled) => {
                if (!sendSignal || !targetUserId || !targetClientId) return
                await sendSignal(targetUserId, targetClientId, {
                  signal_type: 'media_state',
                  payload: { videoEnabled: Boolean(videoEnabled) }
                })
              }
              broadcastVideoState = async (videoEnabled) => {
                for (const [targetUserId, ids] of clientIdsByUser.entries()) {
                  if (targetUserId === myUserId) continue
                  for (const targetClientId of ids) {
                    await sendVideoStateTo(targetUserId, targetClientId, videoEnabled)
                  }
                }
              }
              distributeCallKey = async () => {
                if (!exchange?.callKey()) return
                for (const [targetUserId, ids] of clientIdsByUser.entries()) {
                  if (targetUserId === myUserId) continue
                  let wrapped = null
                  try {
                    wrapped = await exchange.wrapFor(targetUserId)
                  } catch {}
                  if (!wrapped) continue
                  for (const targetClientId of ids) {
                    await postSignal(roomId, activeCallId, clientId, targetUserId, targetClientId, {
                      signal_type: 'call_key',
                      payload: wrapped
                    })
                  }
                }
              }

              peerManager = createPeerManager({
                iceServers,
                localStream: media.stream,
                onSignalOut: (peerKey, payload) => {
                  const [targetUserId, targetClientId] = String(peerKey).split(':')
                  if (!exchange.callKey()) {
                    pendingOutgoing.push([targetUserId, targetClientId, payload])
                    return
                  }
                  void sendSignal(targetUserId, targetClientId, payload)
                },
                onRemoteStream: (_peerKey, stream) => {
                  syncVoiceReferences()
                  if (stream?.getVideoTracks?.().length) promoteActiveToVideo()
                  notify()
                },
                onPeerState: (_peerKey, peerState) => {
                  syncVoiceReferences()
                  // A failed connection may mean stale TURN credentials.
                  if (peerState === 'failed') void instanceContext.turn.credentials(true).catch(() => null)
                  notify()
                }
              })
            }

            if (initialMuted) peerManager.setAudioMuted(true)
            if (!initialVideo) peerManager.setVideoEnabled(false)

            active = {
              ...serverData,
              callId,
              roomId,
              roomName: opts.roomName || roomId,
              callerName: opts.callerName || opts.roomName || roomId,
              callerUserId: opts.callerUserId || null,
              direction: opts.direction || 'outgoing',
              clientId,
              userId: myUserId,
              mode,
              muted: initialMuted,
              videoEnabled: initialVideo,
              noiseCancellation: media.noiseCancellation !== false,
              echoCancellation: media.echoCancellation !== false,
              canFlip,
              speakerOn: initialSpeaker,
              minimized: false,
              participants: [...participantIds],
              clientIdsByUser,
              peerVideoEnabled: {},
              mediaState: media.mediaState,
              mediaError: media.error,
              startedAt: Date.now()
            }

            const recordPeerClient = (userId, senderClientId) => {
              if (!userId || !senderClientId) return
              const ids = clientIdsByUser.get(userId) ?? new Set()
              ids.add(senderClientId)
              clientIdsByUser.set(userId, ids)
            }

            const flushPendingOutgoing = () => {
              if (!sendSignal || !exchange?.callKey()) return
              const queued = pendingOutgoing.splice(0, pendingOutgoing.length)
              for (const [targetUserId, targetClientId, payload] of queued) {
                void sendSignal(targetUserId, targetClientId, payload)
              }
            }

            const flushPendingIncoming = async () => {
              if (!exchange?.callKey() || !peerManager) return
              const queued = pendingIncoming.splice(0, pendingIncoming.length)
              for (const item of queued) {
                const signal = await exchange.open(item.wire, item.senderUserId).catch(() => null)
                if (signal) await peerManager.handleSignal(item.peerKey, signal, { polite: true })
              }
            }

            if (!livekitJoin) {
              const unsub = instanceContext.socket.on(SOCKET_EVENTS.callSignal, async (event) => {
                if (!active || !peerManager || !exchange) return
                if (event?.call_id && event.call_id !== active.callId && event.call_id !== active.call_id) return
                if (event?.target_client_id && event.target_client_id !== clientId) return
                const senderUserId = event.sender_user_id ?? 'peer'
                const senderClientId = event.sender_client_id ?? null
                if (!senderClientId) return
                recordPeerClient(senderUserId, senderClientId)
                const peerKey = `${senderUserId}:${senderClientId}`
                const decoded = typeof event?.envelope === 'string'
                  ? decodeEnvelope(event.envelope)
                  : event?.envelope

                const ensureParticipant = () => {
                  if (senderUserId === myUserId || participantIds.has(senderUserId)) return false
                  participantIds.add(senderUserId)
                  if (active) active = { ...active, participants: [...participantIds] }
                  return true
                }

                if (decoded?.signal_type === 'ephemeral_key' && decoded.payload?.key) {
                  const wasParticipant = participantIds.has(senderUserId)
                  exchange.addPeerEphemeralKey(senderUserId, fromBase64Url(decoded.payload.key))
                  const added = ensureParticipant()
                  if (!ephemeralSentTo.has(peerKey)) {
                    ephemeralSentTo.add(peerKey)
                    await sendEphemeral(senderUserId, senderClientId)
                  }
                  if (isKeyHolder([...participantIds]) === myUserId) {
                    // Rotate on a new participant; the new holder also rotates
                    // when a lower-id participant joins.
                    if (!wasParticipant || !exchange.callKey()) exchange.generateCallKey()
                    await distributeCallKey?.()
                    if (active) notify()
                  } else if (added) {
                    // Wait for the holder's rotated key before connecting the
                    // newly discovered participant; keep old keys only to
                    // decrypt in-flight signals.
                    if (exchange.callKey()) exchange.rotate()
                  }
                  if (active) await sendVideoStateTo?.(senderUserId, senderClientId, active.videoEnabled)
                  return
                }

                if (decoded?.signal_type === 'call_key' && decoded.payload) {
                  await exchange.unwrap(decoded.payload).catch(() => null)
                  if (!exchange.callKey()) return
                  flushPendingOutgoing()
                  await flushPendingIncoming()
                  if (active) notify()
                  return
                }

                let signal = decoded
                if (!signal) {
                  if (!exchange.callKey()) {
                    if (typeof event?.envelope === 'string') {
                      pendingIncoming.push({ peerKey, wire: event.envelope, senderUserId })
                    }
                    return
                  }
                  signal = await exchange.open(event.envelope, senderUserId).catch(() => null)
                }
                if (!signal) return
                if (signal.signal_type === 'media_state') {
                  if (active) {
                    active = {
                      ...active,
                      mode: signal.payload?.videoEnabled ? 'video' : active.mode,
                      peerVideoEnabled: {
                        ...(active.peerVideoEnabled ?? {}),
                        [peerKey]: Boolean(signal.payload?.videoEnabled)
                      }
                    }
                    notify()
                  }
                  return
                }
                if (signal.signal_type === 'leave') {
                  peerManager.closePeer(peerKey)
                  syncVoiceReferences()
                  const ids = clientIdsByUser.get(senderUserId)
                  ids?.delete(senderClientId)
                  if (!ids || ids.size === 0) {
                    clientIdsByUser.delete(senderUserId)
                    participantIds.delete(senderUserId)
                  }
                  if (active) {
                    const peerVideoEnabled = { ...(active.peerVideoEnabled ?? {}) }
                    delete peerVideoEnabled[peerKey]
                    active = { ...active, participants: [...participantIds], peerVideoEnabled }
                    const hasRemainingPeer = [...participantIds].some((id) => id !== myUserId)
                    if (!hasRemainingPeer) {
                      notify()
                      void api.end()
                    } else {
                      if (isKeyHolder([...participantIds]) === myUserId) {
                        exchange.generateCallKey()
                        await distributeCallKey?.()
                      }
                      notify()
                    }
                  }
                  return
                }
                await peerManager.handleSignal(peerKey, signal, { polite: true })
              })
              if (typeof unsub === 'function') signalUnsub = unsub
            }

            if (!livekitJoin && sendEphemeral) {
              for (const [targetUserId, ids] of clientIdsByUser.entries()) {
                if (targetUserId === myUserId) continue
                for (const targetClientId of ids) {
                  const peerKey = `${targetUserId}:${targetClientId}`
                  if (ephemeralSentTo.has(peerKey)) continue
                  ephemeralSentTo.add(peerKey)
                  await sendEphemeral(targetUserId, targetClientId)
                }
              }
            }

            void applyCallSpeaker(active.speakerOn !== false)
            if (active.direction !== 'incoming') startRingback()
            callHistory.unshift({ ...active, status: 'active', durationSec: 0 })
            trimHistory()
            void persistHistory()
            notify()
            return active
          },
          async connectPeer(targetUserId, targetClientId, opts = {}) {
            // Mesh-only: LiveKit manages its own peer connections.
            if (!peerManager || active?.backend === 'livekit') return null
            const ids = active?.clientIdsByUser?.get?.(targetUserId)
            const resolvedClientId = targetClientId && targetClientId !== 'default'
              ? targetClientId
              : ids?.values?.().next?.().value ?? null
            if (!resolvedClientId) return null
            return peerManager.connectPeer(`${targetUserId}:${resolvedClientId}`, opts)
          },
          async signalPeer(targetUserId, targetClientId, signalPayload) {
            if (!active || active.backend === 'livekit') return
            await postSignal(active.roomId, active.call_id ?? active.callId, active.clientId, targetUserId, targetClientId, signalPayload)
          },
          toggleMute() {
            if (!active) return false
            active = { ...active, muted: !active.muted }
            peerManager?.setAudioMuted(active.muted)
            notify()
            return active.muted
          },
          async switchCamera() {
            if (!active) return false
            const switched = await peerManager?.switchCamera?.()
            if (!switched && active.videoEnabled) {
              instanceContext.storeActions.set('toast', {
                message: instanceContext.i18n.t('calls.switchCameraUnavailable'),
                kind: 'error'
              })
            }
            if (switched) notify()
            return Boolean(switched)
          },
          async toggleVideo() {
            if (!active) return false
            const callId = active.callId
            if (!active.videoEnabled) {
              const localStream = peerManager?.getLocalStream?.() ?? null
              const hasVideo = Boolean(
                localStream &&
                typeof localStream.getVideoTracks === 'function' &&
                localStream.getVideoTracks().length > 0
              )
              if (!hasVideo) {
                const media = await acquireLocalMedia({ audio: false, video: true })
                if (!active || active.callId !== callId) {
                  for (const track of media.stream?.getTracks?.() ?? []) {
                    try { track.stop() } catch {}
                  }
                  return false
                }
                const track = media.stream?.getVideoTracks?.()[0] ?? null
                if (!track) {
                  active = { ...active, videoEnabled: false }
                  notify()
                  return false
                }
                let added = false
                try {
                  added = Boolean(await peerManager?.addLocalTrack?.(track))
                } catch {}
                if (!added) {
                  try { track.stop?.() } catch {}
                  active = { ...active, videoEnabled: false }
                  notify()
                  return false
                }
              }
              if (!active || active.callId !== callId) return false
              const canFlip = await canSwitchCamera({ localStream: peerManager?.getLocalStream?.() ?? null })
              active = { ...active, videoEnabled: true, mode: 'video', canFlip }
              peerManager?.setVideoEnabled(true)
              void broadcastVideoState?.(true)
            } else {
              active = { ...active, videoEnabled: false }
              peerManager?.setVideoEnabled(false)
              void broadcastVideoState?.(false)
            }
            notify()
            return active.videoEnabled
          },
          toggleSpeaker() {
            if (!active) return false
            active = { ...active, speakerOn: !active.speakerOn }
            void applyCallSpeaker(active.speakerOn !== false)
            notify()
            return active.speakerOn
          },
          setNoiseCancellation(enabled) {
            if (!active) return false
            const next = Boolean(enabled)
            instanceContext.voiceEnhance.setNoiseCancellation('calls', next)
            if (peerManager?.native === true && typeof peerManager.setNoiseCancellation === 'function') {
              void peerManager.setNoiseCancellation(next)
            }
            if (active.noiseCancellation !== next) {
              active = { ...active, noiseCancellation: next }
              notify()
            }
            return next
          },
          toggleNoiseCancellation() {
            if (!active) return false
            return api.setNoiseCancellation(active.noiseCancellation === false)
          },
          setEchoCancellation(enabled) {
            if (!active) return false
            const next = Boolean(enabled)
            instanceContext.voiceEnhance.setEchoCancellation('calls', next)
            if (peerManager?.native === true && typeof peerManager.setEchoCancellation === 'function') {
              void peerManager.setEchoCancellation(next)
            }
            if (active.echoCancellation !== next) {
              active = { ...active, echoCancellation: next }
              notify()
            }
            return next
          },
          toggleEchoCancellation() {
            if (!active) return false
            return api.setEchoCancellation(active.echoCancellation === false)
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
            const leaveNotifier = sendLeaveSignal
            stopRingtone()
            stopPreview()
            void stopRingback()
            void resetNativeCallAudio()
            resetCallAudio()
            signalUnsub?.()
            signalUnsub = null
            sendLeaveSignal = null
            sendVideoStateTo = null
            broadcastVideoState = null
            distributeCallKey = null
            peerManager?.closeAll()
            peerManager = null
            disposeVoiceHandle()

            const endedAt = Date.now()
            const durationSec = Math.max(0, Math.round((endedAt - (ended.startedAt ?? endedAt)) / 1000))
            const idx = callHistory.findIndex((c) => c.callId === ended.callId)
            if (idx !== -1) {
              callHistory[idx] = { ...callHistory[idx], mode: ended.mode, status: 'ended', endedAt, durationSec }
            }
            void persistHistory()
            // Clear the active call and notify immediately so UI media elements
            // are torn down before any network round-trip.
            active = null
            notify()

            const token = getSessionToken()
            if (typeof globalThis.fetch === 'function') {
              try {
                const endRes = await fetch(`/api/v1/rooms/${encodeURIComponent(ended.roomId)}/calls/${encodeURIComponent(ended.callId)}/end?mode=${encodeURIComponent(ended.mode === 'video' ? 'video' : 'voice')}`, {
                  method: 'POST',
                  headers: token ? { authorization: `Bearer ${token}` } : {}
                })
                // Only the initiator/room owner may close the call record. A
                // regular callee leaves the call and tells the remaining
                // peers, so a 1:1 caller can end the session on their behalf.
                if (endRes?.status === 403 && token) {
                  // Notify while still in call occupancy; the signal endpoint
                  // rejects senders that have already left.
                  await leaveNotifier?.().catch(() => null)
                  await fetch(`/api/v1/rooms/${encodeURIComponent(ended.roomId)}/calls/${encodeURIComponent(ended.callId)}/leave`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                    body: JSON.stringify({ client_id: ended.clientId, mode: ended.mode === 'video' ? 'video' : 'voice' })
                  }).catch(() => null)
                }
              } catch {}
            }
          }
        }

        // Incoming calls arrive as room events; without this they never reach
        // the incoming-call modal.
        instanceContext.socket.on(SOCKET_EVENTS.callStarted, (event) => {
            if (!event?.call_id || !event?.room_id) return
            if (active) return
            if (event.initiator_id && event.initiator_id === getMyUserId()) return
            if (incomingCall?.callId === event.call_id) return
            const eventRoomName = event.room_name && event.room_name !== event.room_id ? event.room_name : null
            api.receiveIncoming({
              callId: event.call_id,
              roomId: event.room_id,
              roomName: eventRoomName ?? defaultRoomName(),
              callerName: event.initiator_name ?? (event.initiator_id ? placeholderName(event.initiator_id) : 'Caller'),
              callerUserId: event.initiator_id ?? null,
              mode: event.mode ?? 'voice',
              roomMemberCount: event.room_member_count ?? event.roomMemberCount ?? 0
            })
            void resolveIncomingNames(event.call_id, event.room_id, event.initiator_id ?? null, {
              roomName: eventRoomName,
              callerName: event.initiator_name ?? null
            })
          })

          // Another device of the answering user picked up the call: stop
          // ringing and dismiss the modal here. Other group-call invitees keep
          // ringing until they answer or their own incoming timeout expires.
          instanceContext.socket.on(SOCKET_EVENTS.callAnswered, (event) => {
            if (!event?.call_id) return
            if (active && (active.callId === event.call_id || active.call_id === event.call_id)) {
              void stopRingback()
            }
            if (!event.answered_by || event.answered_by !== getMyUserId()) return
            clearIncomingCall(event.call_id)
          })

          // The call ended elsewhere (another device or the other party):
          // drop the ring, tear down this device's media and settle the row.
          instanceContext.socket.on(SOCKET_EVENTS.callEnded, (event) => {
            if (!event?.call_id) return
            const endedAt = event.ended_at ? Date.parse(event.ended_at) : Date.now()
            const idx = callHistory.findIndex((entry) => entry.callId === event.call_id)
            if (idx !== -1) {
              const entry = callHistory[idx]
              callHistory[idx] = {
                ...entry,
                status: 'ended',
                endedAt,
                durationSec: Number(event.duration_seconds) || entry.durationSec || 0
              }
            }
            const endedIncoming = incomingCall?.callId === event.call_id
            const endedActive = Boolean(active && (active.callId === event.call_id || active.call_id === event.call_id))
            const endedMode = endedActive ? active.mode : null
            if (idx !== -1 && endedMode) {
              callHistory[idx] = { ...callHistory[idx], mode: endedMode }
            }
            if (idx !== -1) void persistHistory()
            if (endedIncoming) incomingCall = null
            if (endedIncoming || endedActive) {
              stopRingtone()
              stopPreview()
              void stopRingback()
            }
            void dismissNativeIncomingCall(event.call_id)
            if (endedActive) {
              void resetNativeCallAudio()
              resetCallAudio()
              signalUnsub?.()
              signalUnsub = null
              sendLeaveSignal = null
              sendVideoStateTo = null
              broadcastVideoState = null
              distributeCallKey = null
              peerManager?.closeAll()
              peerManager = null
              disposeVoiceHandle()
              active = null
            }
            notify()
          })

        void configureNativeCallUI(getActiveInstance() || globalThis.location?.origin || '')
        const syncNativeAlertPrefs = () => {
          void setNativeCallPreferences({
            ringtone: instanceContext.preferences.get('app:ringtoneEnabled') !== false,
            sound: instanceContext.preferences.get('app:notificationSound') !== false,
            vibration: instanceContext.preferences.get('app:notificationVibration') !== false,
            previews: instanceContext.preferences.get('app:notificationPreviews') !== false,
            language: instanceContext.i18n.getLocale() ?? 'en',
            ringtoneSound: selectedRingtoneSound()
          })
        }
        syncNativeAlertPrefs()
        instanceContext.preferences.subscribe('app:ringtoneEnabled', syncNativeAlertPrefs)
        instanceContext.preferences.subscribe('app:ringtoneSound', () => {
          stopPreview()
          syncNativeAlertPrefs()
        })
        instanceContext.preferences.subscribe('app:notificationSound', syncNativeAlertPrefs)
        instanceContext.preferences.subscribe('app:notificationVibration', syncNativeAlertPrefs)
        instanceContext.preferences.subscribe('app:notificationPreviews', syncNativeAlertPrefs)
        instanceContext.i18n.subscribe(() => syncNativeAlertPrefs())
        instanceContext.lifecycle.onPause(() => { stopPreview() })

        const acceptNativeCall = async (action = {}) => {
          const nativeCallId = String(action.callId ?? action.call_id ?? '')
          const nativeRoomId = String(action.roomId ?? action.room_id ?? '')
          if (!nativeCallId || !nativeRoomId) return null
          if (active) return null
          incomingCall = {
            callId: nativeCallId,
            roomId: nativeRoomId,
            roomName: action.roomName ?? action.room_name ?? defaultRoomName(),
            callerName: action.callerName ?? action.caller_name ?? (action.caller_name ? String(action.caller_name) : 'Caller'),
            mode: action.mode === 'video' ? 'video' : 'voice',
            receivedAt: Date.now()
          }
          const started = await api.acceptIncoming()
          if (started) {
            instanceContext.router.navigate({ rail: 'core.calls', list: 'calls', detail: 'call', id: started.callId })
          }
          return started
        }

        const handleNativeCallAction = (action) => {
          const kind = action?.action || action?.kind || action?.type
          if (kind === 'answer') {
            void acceptNativeCall(action)
            return
          }
          if (kind === 'decline' || kind === 'dismiss') {
            const callId = action?.callId ?? action?.call_id
            if (callId) clearIncomingCall(callId)
            return
          }
          if (kind === 'call.answered' || kind === 'call.cancel') {
            const callId = action?.callId ?? action?.call_id
            if (callId) clearIncomingCall(callId)
          }
        }

        const consumeNativeDismissals = async () => {
          const actions = await consumeNativeCallDismissals()
          for (const action of actions) {
            if (action) handleNativeCallAction(action)
          }
        }

        onNativeCallAction(handleNativeCallAction)
        void consumeNativeCallAction().then((action) => {
          if (!action) return
          if (action.action === 'answer') return acceptNativeCall(action)
          handleNativeCallAction(action)
          return null
        })
        void consumeNativeDismissals()
        instanceContext.lifecycle.onResume(() => { void consumeNativeDismissals() })

        return api
      }
    }
  }
})
