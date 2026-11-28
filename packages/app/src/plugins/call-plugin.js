import { definePlugin } from 'coralite'

/** Level 3, position 24 — voice/video calls using shared TURN credentials. */
export default definePlugin({
  name: 'call',
  server: { context: (pluginContext) => (instanceContext) => ({ active: () => null }) },
  client: {
    context: (pluginContext) => {
      let active = null
      return (instanceContext) => ({
        active: () => active,
        async start(roomId, mode = 'voice') {
          const turn = await instanceContext.turn?.credentials?.()
          const iceServers = turn ? [{
            urls: turn.urls,
            username: turn.username,
            credential: turn.credential
          }] : []
          const token = globalThis.localStorage?.getItem('atoll_session_token')
          const callId = `call-${crypto.randomUUID()}`
          const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls/${encodeURIComponent(callId)}/join`, {
            method: 'POST',
            headers: token ? { 'content-type': 'application/json', authorization: `Bearer ${token}` } : { 'content-type': 'application/json' },
            body: JSON.stringify({ client_id: crypto.randomUUID(), mode, ice_servers: iceServers })
          })
          if (!response.ok) throw new Error(`Call start failed with ${response.status}`)
          active = { ...(await response.json().catch(() => ({}))), callId, roomId, mode }
          return active
        },
        async end() {
          if (!active) return
          const token = globalThis.localStorage?.getItem('atoll_session_token')
          await fetch(`/api/v1/rooms/${encodeURIComponent(active.roomId)}/calls/${encodeURIComponent(active.callId)}/end`, {
            method: 'POST',
            headers: token ? { authorization: `Bearer ${token}` } : {}
          })
          active = null
        }
      })
    }
  }
})
