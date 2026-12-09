import { definePlugin } from 'coralite'

/** Level 1, position 11 - deep link parsing, queueing and native URL delivery. */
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
      const { parseDeepLink } = await import('../lib/deep-link/normalize.js')

      const QUEUE_KEY = 'atoll_deep_link'
      const DEDUP_MS = 1000
      let last = { key: null, at: 0 }

      const readQueue = () => {
        try {
          const parsed = JSON.parse(globalThis.sessionStorage?.getItem?.(QUEUE_KEY) ?? '[]')
          return Array.isArray(parsed) ? parsed : []
        } catch {
          return []
        }
      }

      const writeQueue = (queue) => {
        try {
          if (queue.length) globalThis.sessionStorage?.setItem?.(QUEUE_KEY, JSON.stringify(queue))
          else globalThis.sessionStorage?.removeItem?.(QUEUE_KEY)
        } catch {}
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

      return (instanceContext) => {
        const navigate = (route) => instanceContext?.router?.navigate?.(route)

        /** Replays links queued before authentication. */
        const consume = () => {
          if (!instanceContext?.auth?.session?.()) return false
          const queue = readQueue()
          if (queue.length === 0) return false
          writeQueue([])
          for (const route of queue) navigate(route)
          return true
        }

        const api = {
          parse: (url) => parseDeepLink(url, globalThis.location?.origin ?? 'https://local'),

          /**
           * Routes one incoming URL. Returns false when it was invalid, a
           * duplicate within the dedup window, or queued for later auth.
           */
          receive: async (url, _source = 'external') => {
            const parsed = api.parse(url)
            if (!parsed) return false

            const now = Date.now()
            if (parsed.key === last.key && now - last.at < DEDUP_MS) return false
            last = { key: parsed.key, at: now }

            if (!instanceContext?.auth?.session?.()) {
              writeQueue([...readQueue(), parsed.route])
              return false
            }
            navigate(parsed.route)
            return true
          },

          /** Routes a push payload's deep-link string (e.g. `?rail=chat&id=r_1`). */
          receivePush: (deepLink) => api.receive(deepLink, 'push'),

          consume,
          pending: () => readQueue(),

          getLaunchUrl: async () => {
            if (capacitorApp) {
              const launch = await capacitorApp.getLaunchUrl()
              const url = launch?.url ?? null
              if (url) emitDeepLink(url)
              return url
            }
            return null
          },

          onOpenUrl: async (handler) => {
            if (typeof handler !== 'function') return () => {}

            if (tauriEvent?.listen) {
              const unlisten = await tauriEvent.listen('atoll:deep-link', (event) => {
                const url = typeof event.payload === 'string' ? event.payload : event.payload?.url
                if (url) handler(url)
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
        }

        // Native URL delivery feeds the same queue/router path.
        void (async () => {
          await api.onOpenUrl((url) => { void api.receive(url, 'native') })
          const launchUrl = await api.getLaunchUrl()
          if (launchUrl) await api.receive(launchUrl, 'launch')
        })()

        instanceContext?.auth?.onSessionChange?.((session) => {
          if (session) consume()
        })
        consume()
        return api
      }
    }
  }
})
