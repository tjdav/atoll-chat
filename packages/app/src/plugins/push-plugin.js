import { definePlugin } from 'coralite'

/** Level 3, position 27 - Web Push transport and notification actions. */
export default definePlugin({
  name: 'push',
  server: { context: (_pluginContext) => (_instanceContext) => ({ token: () => null }) },
  client: {
    context: (_pluginContext) => {
      const BROWSER_ID_KEY = 'atoll_browser_id'
      const decodeBase64Url = (value) => {
        let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) base64 += '='
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      }

      const browserId = () => {
        try {
          let id = globalThis.localStorage?.getItem?.(BROWSER_ID_KEY)
          if (!id) {
            id = crypto.randomUUID()
            globalThis.localStorage?.setItem?.(BROWSER_ID_KEY, id)
          }
          return id
        } catch {
          return null
        }
      }

      return (instanceContext) => {
        let token = null

        // "Mark as read" notification action: the service worker forwards the
        // room and the app advances its read state to the newest message.
        const workerContainer = globalThis.navigator?.serviceWorker
        if (workerContainer?.addEventListener) {
          workerContainer.addEventListener('message', (event) => {
            if (event.data?.type !== 'MARK_ROOM_READ') return
            const roomId = String(event.data.roomId ?? '')
            if (roomId) Promise.resolve(instanceContext?.chat?.markRoomRead?.(roomId)).catch(() => {})
          })
        }

        const supported = () =>
          typeof globalThis.navigator?.serviceWorker !== 'undefined' &&
          typeof globalThis.PushManager !== 'undefined' &&
          typeof globalThis.Notification !== 'undefined'

        const authHeaders = () => {
          const current = instanceContext?.auth?.getToken?.() ?? token
          return current ? { authorization: `Bearer ${current}` } : {}
        }

        /** Registers the service worker and resolves its ready registration. */
        const registration = async () => {
          const container = globalThis.navigator?.serviceWorker
          if (!container) return null
          try {
            await container.register('/sw.js', { type: 'module' })
          } catch {}
          return container.ready
        }

        const subscriptionKeys = (subscription) => {
          const json = subscription?.toJSON?.() ?? {}
          return {
            endpoint: json.endpoint ?? subscription?.endpoint ?? null,
            p256dh: json.keys?.p256dh ?? subscription?.getKey?.('p256dh') ?? null,
            auth: json.keys?.auth ?? subscription?.getKey?.('auth') ?? null
          }
        }

        const api = {
          token: () => token,

          supported,

          permission: () => globalThis.Notification?.permission ?? 'denied',

          async requestPermission() {
            if (!globalThis.Notification) return 'denied'
            return globalThis.Notification.requestPermission()
          },

          /** VAPID public key advertised by the server, or null. */
          async vapidKey() {
            const capabilities = await instanceContext?.capabilities?.get?.()
            return capabilities?.push_vapid_public_key ?? null
          },

          /** Legacy native push-token registration. */
          register: async (nextToken) => {
            const response = await fetch('/api/v1/users/me/push-token', {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...authHeaders() },
              body: JSON.stringify({ token: nextToken })
            })
            if (!response.ok) throw new Error(`Push registration failed with ${response.status}`)
            token = nextToken
          },

          /**
           * Registers the service worker and a Web Push subscription, then
           * stores it on the server. Returns null when unsupported/denied.
           */
          async subscribe() {
            if (!supported()) return null
            if (await api.requestPermission() !== 'granted') return null
            const applicationServerKey = await api.vapidKey()
            if (!applicationServerKey) return null

            const ready = await registration()
            if (!ready?.pushManager) return null
            const subscription = await ready.pushManager.getSubscription() ??
              await ready.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: decodeBase64Url(applicationServerKey)
              })
            const keys = subscriptionKeys(subscription)
            const response = await fetch('/api/v1/users/me/push-subscriptions', {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...authHeaders() },
              body: JSON.stringify({
                platform: 'web',
                endpoint: keys.endpoint,
                p256dh: keys.p256dh,
                auth: keys.auth,
                browser_id: browserId(),
                user_agent: globalThis.navigator?.userAgent ?? null,
                device_id: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null
              })
            })
            if (!response.ok) throw new Error(`Push subscription failed with ${response.status}`)
            return response.json().catch(() => ({}))
          },

          /** Revokes the server row and drops the browser subscription. */
          async unsubscribe() {
            const ready = await registration()
            const subscription = await ready?.pushManager?.getSubscription?.()
            if (!subscription) return false
            const endpoint = subscriptionKeys(subscription).endpoint
            try {
              const listRes = await fetch('/api/v1/users/me/push-subscriptions', { headers: authHeaders() })
              if (listRes.ok) {
                const body = await listRes.json().catch(() => ({}))
                const match = (body.subscriptions ?? []).find((row) => row.endpoint === endpoint)
                if (match?.id) {
                  await fetch(`/api/v1/users/me/push-subscriptions/${encodeURIComponent(match.id)}`, {
                    method: 'DELETE',
                    headers: authHeaders()
                  })
                }
              }
            } catch {}
            return subscription.unsubscribe()
          },

          /**
           * The browser's current Web Push subscription keys, or null.
           * Reads the existing registration only (never registers the worker
           * just to display the state, and never waits on `ready`).
           */
          async subscription() {
            const container = globalThis.navigator?.serviceWorker
            const ready = (await container?.getRegistration?.()) ?? null
            const subscription = await ready?.pushManager?.getSubscription?.()
            return subscription ? subscriptionKeys(subscription) : null
          },

          /** Service-worker messages forwarded to the app. */
          onNotification(callback, signal) {
            const container = globalThis.navigator?.serviceWorker
            if (!container?.addEventListener) return () => {}
            const handler = (event) => {
              if (event.data?.type === 'push-notification') callback(event.data.payload ?? event.data)
            }
            container.addEventListener('message', handler)
            const unsub = () => container.removeEventListener?.('message', handler)
            signal?.addEventListener?.('abort', unsub, { once: true })
            return unsub
          }
        }
        return api
      }
    }
  }
})
