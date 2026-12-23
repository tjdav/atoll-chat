import { definePlugin } from 'coralite'

/**
 * Level 1, position 10 - foreground/background lifecycle hooks.
 *
 * Consumers (the shell) decide what backgrounding means; the plugin only
 * reports foreground/background transitions. Web, Capacitor and Tauri each
 * have a small implementation in lib/lifecycle.
 */
export default definePlugin({
  name: 'lifecycle',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      state: () => 'active',
      isForeground: () => true,
      currentState: () => 'foreground',
      onForeground: () => () => {},
      onBackground: () => () => {},
      onMemoryWarning: () => () => {}
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      const clockModule = await import('../lib/lifecycle/background-clock.js')
      const platform = nativePlatform()
      let lifecycle

      if (platform === 'tauri') {
        const { createTauriLifecycle } = await import('../lib/lifecycle/tauri.js')
        lifecycle = createTauriLifecycle({
          currentWindow: globalThis.window?.__TAURI__?.window?.getCurrentWindow?.() ?? null
        })
      } else if (platform !== 'web') {
        const { App } = await import('@capacitor/app')
        const { createCapacitorLifecycle } = await import('../lib/lifecycle/capacitor.js')
        lifecycle = createCapacitorLifecycle({ app: App })
        // Drop the unwrapped native vault key when the app leaves the
        // foreground; the next access re-authenticates (biometric if enrolled).
        if (platform === 'ios' || platform === 'android') {
          lifecycle.onBackground(() => {
            void Promise.resolve(callNative('SecureStorage', 'lock')).catch(() => {})
          })
        }
      } else {
        const { createWebLifecycle } = await import('../lib/lifecycle/web.js')
        lifecycle = createWebLifecycle()
      }

      return (_instanceContext) => {
        const { createBackgroundClock } = clockModule
        const clock = createBackgroundClock({
          isForeground: () => lifecycle.isForeground(),
          subscribe: (onBackground, onForeground) => {
            const controller = new AbortController()
            lifecycle.onBackground(onBackground, controller.signal)
            lifecycle.onForeground(onForeground, controller.signal)
            return () => controller.abort()
          }
        })
        return {
          ...lifecycle,
          backgroundedFor: clock.backgroundedFor,
          onResume: (callback, signal) => lifecycle.onForeground(callback, signal),
          onPause: (callback, signal) => lifecycle.onBackground(callback, signal)
        }
      }
    }
  }
})
