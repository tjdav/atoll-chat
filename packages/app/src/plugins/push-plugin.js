import { definePlugin } from 'coralite'

/** Level 3, position 27 - Web Push transport and notification actions. */
export default definePlugin({
  name: 'push',
  server: { context: (_pluginContext) => (_instanceContext) => ({ token: () => null }) },
  client: {
    context: async (_pluginContext) => {
      const {
        clearNativePushState,
        ensureNativeNotificationChannel,
        nativePushTarget,
        nativeSubscriptionBody,
        onNativePushEvent,
        readNativePushState,
        requestNativeToken,
        writeNativePushState
      } = await import('../lib/push/native-push.js')
      const { getActiveInstance } = await import('../lib/instance.js')
      const {
        configureNativeCallUI,
        ensureNotificationPreviewKey,
        nativePushAvailable,
        onNativeVoipToken,
        getVoipToken,
        resetNotificationPreviewKey
      } = await import('../lib/calls/call-ui.js')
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

      let nativeEventsBound = false

      return (instanceContext) => {
        let token = null
        const nativeTarget = () => nativePushTarget(globalThis.window?.Capacitor)
        const nativeStorage = () => globalThis.localStorage

        // Native taps open the room and foreground pushes become in-app
        // banners. Bound once per app load.
        const bindNativeEvents = (target) => {
          if (nativeEventsBound) return
          nativeEventsBound = true
          const callUI = globalThis.window?.Capacitor?.Plugins?.CallUI ?? globalThis.Capacitor?.Plugins?.CallUI
          if (callUI?.addListener) {
            Promise.resolve(callUI.addListener('notificationAction', (event) => {
              const roomId = event?.room_id ?? event?.roomId
              if (!roomId) return
              instanceContext?.router?.navigate?.({ rail: 'core.chat', list: 'chats', detail: 'chat', id: String(roomId) })
            })).catch(() => {})
          }
          onNativePushEvent(target.plugin, 'pushNotificationActionPerformed', (action) => {
            const data = action?.notification?.data ?? {}
            if (!data.room_id) return
            instanceContext?.router?.navigate?.({ rail: 'core.chat', list: 'chats', detail: 'chat', id: String(data.room_id) })
          })
          onNativePushEvent(target.plugin, 'pushNotificationReceived', (notification) => {
            const data = notification?.data ?? {}
            instanceContext?.notificationRouter?.show?.({
              title: notification?.title ?? 'Atoll Chat',
              body: notification?.body ?? '',
              roomId: data.room_id,
              category: data.type === 'call' ? 'call' : 'message'
            })
          })
        }
        const bootTarget = nativeTarget()
        if (bootTarget) {
          bindNativeEvents(bootTarget)
          void ensureNativeNotificationChannel(bootTarget)
        }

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

        const webPushSupported = () =>
          typeof globalThis.navigator?.serviceWorker !== 'undefined' &&
          typeof globalThis.PushManager !== 'undefined' &&
          typeof globalThis.Notification !== 'undefined'

        const supported = () => Boolean(nativeTarget()) || webPushSupported()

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

          permission: () => {
            if (nativeTarget()) return readNativePushState(nativeStorage())?.token ? 'granted' : 'default'
            return globalThis.Notification?.permission ?? 'denied'
          },

          async requestPermission() {
            if (!globalThis.Notification) return 'denied'
            return globalThis.Notification.requestPermission()
          },

          /** VAPID public key advertised by the server, or null. */
          async vapidKey() {
            const capabilities = await instanceContext?.capabilities?.get?.()
            return capabilities?.push_vapid_public_key ?? null
          },

          /**
           * Registers the service worker and a Web Push subscription, then
           * stores it on the server. Returns null when unsupported/denied.
           */
          async subscribe() {
            const target = nativeTarget()
            if (target) {
              if (!(await nativePushAvailable())) return null
              const deviceToken = await requestNativeToken(target.plugin)
              if (!deviceToken) return null
              await configureNativeCallUI(getActiveInstance() || globalThis.location?.origin || '')
              const notificationPreviewKey = await ensureNotificationPreviewKey()
              const voipToken = target.platform === 'ios' ? await getVoipToken() : null
              const response = await fetch('/api/v1/users/me/push-subscriptions', {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...authHeaders() },
                body: JSON.stringify(nativeSubscriptionBody({
                  platform: target.platform,
                  token: deviceToken,
                  notificationPreviewKey,
                  voipToken,
                  notificationPreviewsEnabled: instanceContext?.preferences?.get?.('app:notificationPreviews') !== false,
                  deviceId: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
                  userAgent: globalThis.navigator?.userAgent ?? null
                }))
              })
              if (!response.ok) throw new Error(`Push subscription failed with ${response.status}`)
              const row = await response.json().catch(() => ({}))
              writeNativePushState(nativeStorage(), {
                token: deviceToken,
                platform: target.platform,
                subscriptionId: row.id ?? null
              })
              return row
            }
            if (!webPushSupported()) return null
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
            if (nativeTarget()) {
              const current = readNativePushState(nativeStorage())
              if (!current) return false
              if (current.subscriptionId) {
                await fetch(`/api/v1/users/me/push-subscriptions/${encodeURIComponent(current.subscriptionId)}`, {
                  method: 'DELETE',
                  headers: authHeaders()
                }).catch(() => {})
              }
              clearNativePushState(nativeStorage())
              await resetNotificationPreviewKey()
              return true
            }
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
            const target = nativeTarget()
            if (target) {
              const current = readNativePushState(nativeStorage())
              return current ? { endpoint: current.token, platform: current.platform } : null
            }
            const container = globalThis.navigator?.serviceWorker
            const ready = (await container?.getRegistration?.()) ?? null
            const subscription = await ready?.pushManager?.getSubscription?.()
            return subscription ? subscriptionKeys(subscription) : null
          },

          /** Push messages and native actions forwarded to the app. */
          onNotification(callback, signal) {
            const target = nativeTarget()
            if (target) {
              const unsub = onNativePushEvent(target.plugin, 'pushNotificationActionPerformed', (action) => {
                callback(action?.notification?.data ?? action ?? {})
              })
              signal?.addEventListener?.('abort', unsub, { once: true })
              return unsub
            }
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

        // Native mobile: automatically request permission and register the
        // push subscription once a session exists, unless the user disabled
        // notifications in Settings.
        const autoSubscribe = async () => {
          const target = nativeTarget()
          if (!target) return null
          if (readNativePushState(nativeStorage())) return null
          if (!instanceContext?.auth?.getToken?.()) return null
          try {
            return await api.subscribe()
          } catch {
            return null
          }
        }
        if (nativeTarget()) {
          instanceContext?.auth?.onSessionChange?.((session) => {
            if (session) void autoSubscribe()
          })
          void autoSubscribe()
          const syncNativeSubscription = async (voipTokenOverride = null) => {
            const target = nativeTarget()
            const current = readNativePushState(nativeStorage())
            if (!target || !current?.token || !instanceContext?.auth?.getToken?.()) return
            try {
              await configureNativeCallUI(getActiveInstance() || globalThis.location?.origin || '')
              const voipToken = target.platform === 'ios'
                ? (voipTokenOverride ?? await getVoipToken())
                : null
              const response = await fetch('/api/v1/users/me/push-subscriptions', {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...authHeaders() },
                body: JSON.stringify(nativeSubscriptionBody({
                  platform: target.platform,
                  token: current.token,
                  notificationPreviewKey: await ensureNotificationPreviewKey(),
                  voipToken,
                  notificationPreviewsEnabled: instanceContext?.preferences?.get?.('app:notificationPreviews') !== false,
                  deviceId: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
                  userAgent: globalThis.navigator?.userAgent ?? null
                }))
              })
              if (response.ok) {
                const row = await response.json().catch(() => ({}))
                writeNativePushState(nativeStorage(), {
                  token: current.token,
                  platform: target.platform,
                  subscriptionId: row?.id ?? current.subscriptionId ?? null
                })
              }
            } catch {}
          }
          instanceContext?.preferences?.subscribe?.('app:notificationPreviews', () => {
            void syncNativeSubscription()
          })
          if (nativeTarget()?.platform === 'ios') {
            onNativeVoipToken((voipToken) => {
              void syncNativeSubscription(voipToken)
            })
          }
        }
        return api
      }
    }
  }
})
