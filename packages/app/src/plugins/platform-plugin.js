import { definePlugin } from 'coralite'

/** Level 0, position 0 — platform identity, host runtime, and responsive viewport category. */
export default definePlugin({
  name: 'platform',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      name: 'web',
      runtime: 'web',
      isNative: false,
      category: () => 'desktop'
    })
  },
  client: {
    context: async (_pluginContext) => {
      const staleBuild = await import('../lib/stale-build.js')
      staleBuild.installStaleBuildHandling()
      const { startSafeAreaSync } = await import('../lib/platform/safe-area.js')
      startSafeAreaSync()
      const detectRuntime = () => {
        if (globalThis.Capacitor?.isNativePlatform?.()) return 'capacitor'
        if (globalThis.__TAURI__ || globalThis.__TAURI_INTERNALS__) return 'tauri'
        return 'web'
      }

      const detectCategory = () => {
        const width = typeof globalThis.innerWidth === 'number' ? globalThis.innerWidth : 1280
        const height = typeof globalThis.innerHeight === 'number' ? globalThis.innerHeight : 800
        if (width < 768) return 'mobile'
        // Portrait tablets use the compact/mobile shell so the three panes
        // never squash into a narrow column.
        if (width < 1024) return height > width ? 'mobile' : 'tablet'
        return 'desktop'
      }

      return (_instanceContext) => {
        const runtime = detectRuntime()
        return {
          name: runtime,
          runtime,
          isNative: runtime !== 'web',
          category: detectCategory,
          staleBuild,
          onResize: (callback, signal) => {
            globalThis.addEventListener?.('resize', () => callback(detectCategory()), { signal })
          }
        }
      }
    }
  }
})
