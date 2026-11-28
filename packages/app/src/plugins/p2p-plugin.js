import { definePlugin } from 'coralite'

/** Level 3, position 26 — P2P file transfer facade. */
export default definePlugin({
  name: 'p2p',
  server: { context: (pluginContext) => (instanceContext) => ({ supported: () => false }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      supported: () => typeof RTCPeerConnection !== 'undefined',
      send: async () => null,
      cancel: async () => {}
    })
  }
})
