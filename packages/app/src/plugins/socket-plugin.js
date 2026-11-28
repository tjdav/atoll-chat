import { definePlugin } from 'coralite'

/** Level 2, position 18 — websocket client with trigger/on/subscribe/reconnect. */
export default definePlugin({
  name: 'socket',
  server: {
    context: (pluginContext) => (instanceContext) => ({ connected: () => false })
  },
  client: {
    context: (pluginContext) => {
      const handlers = new Map()
      let connected = false
      return (instanceContext) => ({
        connected: () => connected,
        on: (event, callback, signal) => {
          if (!handlers.has(event)) handlers.set(event, new Set())
          handlers.get(event).add(callback)
          signal?.addEventListener('abort', () => handlers.get(event)?.delete(callback), { once: true })
        },
        trigger: (event, payload) => {
          const name = event.startsWith('client-') ? event : `client-${event}`
          for (const callback of handlers.get(name) ?? []) callback(payload)
        },
        subscribeChannel: (channel) => ({ channel }),
        unsubscribeChannel: (channel) => channel,
        reconnect: () => { connected = true }
      })
    }
  }
})
