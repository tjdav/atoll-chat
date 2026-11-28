import { definePlugin } from 'coralite'

/** Level 2, position 17 — message send/receive facade. */
export default definePlugin({
  name: 'chat',
  server: {
    context: (pluginContext) => (instanceContext) => ({ rooms: () => [] })
  },
  client: {
    context: (pluginContext) => {
      const listeners = new Set()
      return (instanceContext) => ({
        send: async (roomId, plaintext) => ({ roomId, plaintext, sendState: 'sending' }),
        onMessage(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        }
      })
    }
  }
})
