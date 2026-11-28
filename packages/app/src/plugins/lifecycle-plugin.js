import { definePlugin } from 'coralite'

/** Level 1, position 10 — foreground/background lifecycle hooks. */
export default definePlugin({
  name: 'lifecycle',
  server: {
    context: (pluginContext) => (instanceContext) => ({ state: () => 'active' })
  },
  client: {
    context: (pluginContext) => {
      const listeners = new Set()
      document?.addEventListener?.('visibilitychange', () => {
        const event = document.hidden ? 'pause' : 'resume'
        for (const listener of listeners) listener(event)
      })
      return (instanceContext) => ({
        onResume(callback, signal) {
          const wrapped = (event) => { if (event === 'resume') callback() }
          listeners.add(wrapped)
          signal?.addEventListener('abort', () => listeners.delete(wrapped), { once: true })
        },
        onPause(callback, signal) {
          const wrapped = (event) => { if (event === 'pause') callback() }
          listeners.add(wrapped)
          signal?.addEventListener('abort', () => listeners.delete(wrapped), { once: true })
        }
      })
    }
  }
})
