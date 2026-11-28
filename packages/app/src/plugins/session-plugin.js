import { definePlugin } from 'coralite'

/** Level 3, position 25 — persistent sessions with client-side signal verification. */
export default definePlugin({
  name: 'session',
  server: { context: (pluginContext) => (instanceContext) => ({ list: () => [] }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      list: async (roomId) => {
        const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`)
        if (!response.ok) throw new Error(`Session list failed with ${response.status}`)
        return response.json()
      },
      join: async (roomId, sessionId) => {
        const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/join`, { method: 'POST' })
        return response.json().catch(() => ({}))
      },
      leave: async (roomId, sessionId) => {
        await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/leave`, { method: 'POST' })
      },
      /** Server relays signals but does not verify the envelope; clients verify against KT identity. */
      verifySignal: async (envelope, identityPublicKey) => {
        const key = await crypto.subtle.importKey('raw', identityPublicKey, { name: 'Ed25519' }, false, ['verify'])
        return crypto.subtle.verify('Ed25519', key, envelope.signature, envelope.payload)
      }
    })
  }
})
