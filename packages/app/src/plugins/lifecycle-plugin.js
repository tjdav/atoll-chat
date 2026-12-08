import { definePlugin } from 'coralite'

/**
 * Level 1, position 10 - foreground/background lifecycle hooks.
 *
 * Consumers (the shell) decide what backgrounding means; the plugin only
 * reports foreground/background transitions.
 */
export default definePlugin({
  name: 'lifecycle',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ state: () => 'active' })
  },
  client: {
    context: (_pluginContext) => {
      const listeners = new Set()

      const apply = () => {
        const event = document?.hidden ? 'background' : 'foreground'
        for (const listener of listeners) listener(event)
      }

      document?.addEventListener?.('visibilitychange', apply)
      globalThis.addEventListener?.('pagehide', () => {
        for (const listener of listeners) listener('background')
      })
      globalThis.addEventListener?.('pageshow', apply)

      return (_instanceContext) => ({
        isForeground: () => !document?.hidden,
        onForeground(callback, signal) {
          const wrapped = (event) => { if (event === 'foreground') callback() }
          listeners.add(wrapped)
          signal?.addEventListener?.('abort', () => listeners.delete(wrapped), { once: true })
        },
        onBackground(callback, signal) {
          const wrapped = (event) => { if (event === 'background') callback() }
          listeners.add(wrapped)
          signal?.addEventListener?.('abort', () => listeners.delete(wrapped), { once: true })
        },
        onResume(callback, signal) {
          const wrapped = (event) => { if (event === 'foreground') callback() }
          listeners.add(wrapped)
          signal?.addEventListener?.('abort', () => listeners.delete(wrapped), { once: true })
        },
        onPause(callback, signal) {
          const wrapped = (event) => { if (event === 'background') callback() }
          listeners.add(wrapped)
          signal?.addEventListener?.('abort', () => listeners.delete(wrapped), { once: true })
        }
      })
    }
  }
})
