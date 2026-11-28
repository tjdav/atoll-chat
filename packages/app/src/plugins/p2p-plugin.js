import { definePlugin } from 'coralite'

/** Level 3, position 26 — P2P signalling and data-channel transfer. */
export default definePlugin({
  name: 'p2p',
  server: { context: (pluginContext) => (instanceContext) => ({ supported: () => false }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      supported: () => typeof RTCPeerConnection !== 'undefined',
      signal: async (roomId, signal) => {
        const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/p2p/signal`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(signal)
        })
        if (!response.ok) throw new Error(`P2P signal failed with ${response.status}`)
        return response.json().catch(() => ({}))
      },
      onSignal: (callback, signal) => {
        const socket = instanceContext.socket
        return socket?.on?.('p2p.signal', callback, signal)
      },
      send: async () => null,
      cancel: async () => {}
    })
  }
})
