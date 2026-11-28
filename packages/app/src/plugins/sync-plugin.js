import { definePlugin } from 'coralite'

/** Level 2, position 15 — sync engine facade. */
export default definePlugin({
  name: 'sync',
  server: {
    context: (pluginContext) => (instanceContext) => ({ status: () => 'idle' })
  },
  client: {
    context: (pluginContext) => {
      let status = 'idle'
      const listeners = new Set()
      return (instanceContext) => ({
        status: () => status,
        onStatus(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        },
        async flush() {
          status = 'syncing'
          for (const callback of listeners) callback(status)
          status = 'idle'
          for (const callback of listeners) callback(status)
        }
      })
    }
  }
})
