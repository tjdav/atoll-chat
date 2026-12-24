import { definePlugin } from 'coralite'

/**
 * Level 3, position 33 - settings facade over `app:` preferences.
 *
 * Persistence, encryption and subscriptions come from the preferences
 * plugin; this layer only owns the `app:` namespace rules.
 */
export default definePlugin({
  name: 'settings',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ get: () => null })
  },
  client: {
    context: async (_pluginContext) => {
      const { startStatusBarSync } = await import('../lib/appearance/status-bar.js')
      const statusBar = startStatusBarSync()
      return (instanceContext) => {
        const preferences = instanceContext?.preferences
        statusBar.observeRouter?.(instanceContext?.router)
        // The saved appearance applies at boot on every page, not only after
        // the settings surface has been opened.
        const applyTheme = () => {
          if (typeof document === 'undefined') return
          document.documentElement.dataset.theme = preferences?.get?.('app:theme') ?? 'system'
          statusBar.sync?.()
        }
        applyTheme()
        preferences?.subscribe?.('app:theme', applyTheme)
        const assertKey = (key) => {
          if (typeof key !== 'string' || !key) throw new Error('Setting key must be a non-empty string')
          if (key.startsWith('_') || key.startsWith('ext:')) throw new Error('Settings plugin only writes app: keys')
        }
        return {
          get: (key) => preferences.get(`app:${key}`),
          set: (key, value) => {
            assertKey(key)
            // preferences notifies subscribers synchronously (including late loads).
            preferences.set(`app:${key}`, value)
          },
          subscribe: (key, callback, signal) => {
            assertKey(key)
            return preferences.subscribe(`app:${key}`, callback, { signal })
          },
          list: () => preferences.keys().filter((key) => key.startsWith('app:'))
        }
      }
    }
  }
})
