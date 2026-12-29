import { definePlugin } from 'coralite'

/** Level 2, position 18 — Sockudo WebSocket client with /ws/auth, trigger/on/subscribe, and backoff reconnect. */
export default definePlugin({
  name: 'socket',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ connected: () => false })
  },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const { resolveInstanceEndpoint } = await import('../lib/instance.js')
      const { createSockudoClient } = await import('../lib/realtime/sockudo-client.js')
      const client = createSockudoClient()

      return (instanceContext) => ({
        connected: () => client.connected(),
        socketId: () => client.socketId(),
        /** disconnected | connecting | connected | reconnecting */
        state: () => client.state(),
        connect: async () => {
          const caps = await instanceContext?.capabilities?.get?.()
          const wsCaps = caps?.websocket
          if (!wsCaps?.url) return
          client.connect({
            url: wsCaps.url,
            appKey: wsCaps.app_key,
            authEndpoint: resolveInstanceEndpoint(wsCaps.auth_endpoint ?? '/ws/auth'),
            // Use the in-memory session token first: secure storage unlocks the
            // native vault, which would prompt for biometrics on every socket
            // resume/reconnect after backgrounding.
            getToken: async () =>
              getSessionToken() ?? (await instanceContext?.secureStorage?.get?.('session_token'))
          })
        },
        disconnect: () => client.disconnect(),
        /** App backgrounded: drop the socket without reconnecting. */
        pause: () => client.pause(),
        /** App foregrounded: reconnect with the last configuration. */
        resume: () => client.resume(),
        on: (event, callback, signal) => client.on(event, callback, signal),
        /** Fires only after a dropped connection is re-established. */
        onReconnect: (callback, signal) => client.on(SOCKET_EVENTS.reconnect, callback, signal),
        trigger: (event, payload, channel) => client.trigger(event, payload, channel),
        subscribeChannel: (channel) => client.subscribeChannel(channel),
        unsubscribeChannel: (channel) => client.unsubscribeChannel(channel),
        subscribeUser: (userId) => (userId ? client.subscribeChannel(`private-user-${userId}`) : undefined),
        subscribeRoom: (roomId) => (roomId ? client.subscribeChannel(`private-room-${roomId}`) : undefined),
        reconnect: () => client.reconnect()
      })
    }
  }
})
