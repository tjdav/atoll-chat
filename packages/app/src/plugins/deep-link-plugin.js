import { definePlugin } from 'coralite'

/** Level 1, position 11 — deep link parsing and native URL delivery. */
export default definePlugin({
  name: 'deepLink',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      parse: (url) => {
        const parsed = new URL(url, 'https://local')
        return {
          route: parsed.pathname,
          params: Object.fromEntries(parsed.searchParams)
        }
      }
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { nativePlatform } = await import('../lib/native-bridges.js')
      const parseUrl = (url, base) => {
        const parsed = new URL(url, base)
        return {
          route: parsed.pathname,
          params: Object.fromEntries(parsed.searchParams)
        }
      }
      const platform = nativePlatform()
      let capacitorApp = null

      if (platform !== 'web' && platform !== 'tauri') {
        try {
          ({ App: capacitorApp } = await import('@capacitor/app'))
        } catch {
        }
      }

      const emitDeepLink = (url) => {
        if (!url || typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
          return
        }
        globalThis.dispatchEvent(new CustomEvent('atoll:deep-link', { detail: { url } }))
      }

      const tauriEvent = platform === 'tauri'
        ? (window.__TAURI__?.event ?? window.__TAURI__?.core?.event ?? null)
        : null

      return (_instanceContext) => ({
        parse: (url) => parseUrl(url, location.origin),
        getLaunchUrl: async () => {
          if (capacitorApp) {
            const launch = await capacitorApp.getLaunchUrl()
            const url = launch?.url ?? null
            if (url) {
              emitDeepLink(url)
            }
            return url
          }
          return null
        },
        onOpenUrl: async (handler) => {
          if (typeof handler !== 'function') {
            return () => {
            }
          }

          if (tauriEvent?.listen) {
            const unlisten = await tauriEvent.listen('atoll:deep-link', (event) => {
              const url = typeof event.payload === 'string' ? event.payload : event.payload?.url
              if (url) {
                handler(url)
              }
            })
            return () => (typeof unlisten === 'function' ? unlisten() : unlisten?.remove?.())
          }

          if (capacitorApp) {
            const handle = await capacitorApp.addListener('appUrlOpen', (event) => {
              const url = event?.url
              if (url) {
                emitDeepLink(url)
                handler(url)
              }
            })
            return () => handle?.remove?.()
          }

          const listener = (event) => handler(event?.detail?.url ?? event?.detail)
          globalThis.addEventListener?.('atoll:deep-link', listener)
          return () => globalThis.removeEventListener?.('atoll:deep-link', listener)
        }
      })
    }
  }
})
