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
      const { applyRootTheme, prefersDarkScheme, readNativeScheme, watchSystemColorScheme } = await import('../lib/appearance/scheme.js')
      const statusBar = startStatusBarSync()
      return (instanceContext) => {
        const preferences = instanceContext?.preferences
        statusBar.observeRouter?.(instanceContext?.router)
        // The saved appearance applies at boot on every page, not only after
        // the settings surface has been opened. Root data-theme is always the
        // resolved scheme so CSS tokens do not depend on WebView media-query
        // behavior (Android WebView can report light while the OS is dark).
        let systemPrefersDark = prefersDarkScheme()
        // On Android Capacitor shells the native Appearance bridge is authoritative;
        // WebView can fire a stray light `prefers-color-scheme` change while the
        // OS is dark, which must not overwrite the native value. iOS keeps the
        // reliable WebKit media query as the live source.
        let nativeSchemeKnown = false
        const applyTheme = () => {
          if (typeof document === 'undefined') return
          applyRootTheme({
            root: document.documentElement,
            mode: preferences?.get?.('app:theme'),
            systemPrefersDark
          })
          statusBar.sync?.()
        }
        const setSystemScheme = (nextDark, { native = false } = {}) => {
          if (typeof nextDark !== 'boolean') return
          if (native) nativeSchemeKnown = true
          else if (nativeSchemeKnown) return
          if (nextDark === systemPrefersDark) return
          systemPrefersDark = nextDark
          applyTheme()
        }
        applyTheme()
        preferences?.subscribe?.('app:theme', applyTheme)
        watchSystemColorScheme((nextDark) => setSystemScheme(nextDark))
        const refreshNativeScheme = () => {
          void readNativeScheme().then((native) => {
            if (native) setSystemScheme(native.dark, { native: native.authoritative })
          })
        }
        refreshNativeScheme()
        globalThis.window?.Capacitor?.Plugins?.Appearance?.addListener?.('change', (event) => {
          setSystemScheme(event?.dark, { native: true })
        })
        globalThis.document?.addEventListener?.('visibilitychange', () => {
          if (!globalThis.document.hidden) refreshNativeScheme()
        })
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
