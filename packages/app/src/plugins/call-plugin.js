import { definePlugin } from 'coralite'

/** Level 3, position 24 — voice/video calls using shared TURN credentials. */
export default definePlugin({
  name: 'call',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      active: () => null,
      history: () => []
    })
  },
  client: {
    context: (_pluginContext) => {
      let active = null
      const callHistory = []
      const listeners = new Set()

      const notify = () => {
        for (const cb of listeners) cb(active)
      }

      return (instanceContext) => ({
        active: () => active,
        history: () => [...callHistory],
        onChange(callback, signal) {
          listeners.add(callback)
          const unsub = () => listeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },
        async start(roomId, mode = 'voice') {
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
          const callId = `call-${crypto.randomUUID()}`
          let serverData = {}

          if (typeof globalThis.fetch === 'function') {
            try {
              let clientId = null
              if (token) {
                const devRes = await fetch('/api/v1/users/me/devices', {
                  headers: { authorization: `Bearer ${token}` }
                })
                if (devRes.ok) {
                  const devBody = await devRes.json().catch(() => ({}))
                  clientId = devBody.devices?.[0]?.client_id ?? null
                }
              }
              const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}/join`, {
                method: 'POST',
                headers: token ? { 'content-type': 'application/json', authorization: `Bearer ${token}` } : { 'content-type': 'application/json' },
                body: JSON.stringify({ client_id: clientId ?? crypto.randomUUID(), mode, ice_servers: iceServers })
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

          active = {
            ...serverData,
            callId,
            roomId,
            mode,
            muted: false,
            videoEnabled: mode === 'video',
            startedAt: Date.now()
          }
          callHistory.unshift({ ...active, status: 'active' })
          notify()
          return active
        },
        toggleMute() {
          if (!active) return false
          active = { ...active, muted: !active.muted }
          notify()
          return active.muted
        },
        toggleVideo() {
          if (!active) return false
          active = { ...active, videoEnabled: !active.videoEnabled }
          notify()
          return active.videoEnabled
        },
        async end() {
          if (!active) return
          const ended = active
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (typeof globalThis.fetch === 'function') {
            try {
              await fetch(`/api/v1/rooms/${encodeURIComponent(ended.roomId)}/calls/${encodeURIComponent(ended.callId)}/end`, {
                method: 'POST',
                headers: token ? { authorization: `Bearer ${token}` } : {}
              })
            } catch {}
          }
          const idx = callHistory.findIndex((c) => c.callId === ended.callId)
          if (idx !== -1) {
            callHistory[idx] = { ...callHistory[idx], status: 'ended', endedAt: Date.now() }
          }
          active = null
          notify()
        }
      })
    }
  }
})
