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
          const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mode, ice_servers: iceServers })
          })
          if (!response.ok) throw new Error(`Call start failed with ${response.status}`)
          active = { ...(await response.json().catch(() => ({}))), roomId, mode }
          return active
        },
        async end(callId) {
          await fetch(`/api/v1/calls/${encodeURIComponent(callId)}`, { method: 'DELETE' })
          active = null
        }
      })
    }
  }
})
