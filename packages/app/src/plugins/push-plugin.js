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
        nativePushPermission,
        onNativePushEvent,
        readNativePushState,
        requestNativeToken,
        writeNativePushState,
        unifiedPushRegistration,
        registerUnifiedPush,
        unregisterUnifiedPush,
        checkAndroidNotificationPermission,
        requestAndroidNotificationPermission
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
      const {
        createPreviewKeyRecord,
        deletePreviewKeyRecord,
        deletePreviewMeta,
        loadPreviewKeyRecord,
        loadPreviewMeta,
        previewAccountRecordId,
        savePreviewKeyRecord,
        savePreviewMeta
      } = await import('../lib/notifications/web-preview.js')
      const BROWSER_ID_KEY = 'atoll_browser_id'
      const PUSH_OPT_OUT_KEY = 'atoll_push_disabled'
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
        const statusListeners = new Set()
        let lastError = null
        const nativeTarget = () => nativePushTarget(globalThis.window?.Capacitor)
        const nativeStorage = () => globalThis.localStorage
        const notifyStatus = () => {
          for (const callback of [...statusListeners]) {
            try { callback() } catch {}
          }
        }
        const readOptOut = () => {
          try { return nativeStorage()?.getItem?.(PUSH_OPT_OUT_KEY) === '1' } catch { return false }
        }
        const writeOptOut = (disabled) => {
          try {
            if (disabled) nativeStorage()?.setItem?.(PUSH_OPT_OUT_KEY, '1')
            else nativeStorage()?.removeItem?.(PUSH_OPT_OUT_KEY)
          } catch {}
        }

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
              instanceContext.router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id: String(roomId) })
            })).catch(() => {})
          }
          if (target.transport === 'apns') {
            onNativePushEvent(target.plugin, 'pushNotificationActionPerformed', (action) => {
              const data = action?.notification?.data ?? {}
              if (!data.room_id) return
              instanceContext.router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id: String(data.room_id) })
            })
            onNativePushEvent(target.plugin, 'pushNotificationReceived', (notification) => {
              const data = notification?.data ?? {}
              instanceContext.notificationRouter.show({
                title: notification?.title ?? 'Atoll Chat',
                body: notification?.body ?? '',
                roomId: data.room_id,
                category: data.type === 'call' ? 'call' : 'message'
              })
            })
          }
        }
        const initializeNative = () => {
          const target = nativeTarget()
          if (!target) return false
          bindNativeEvents(target)
          void ensureNativeNotificationChannel(target)
          return true
        }
        initializeNative()

        // "Mark as read" notification action: the service worker forwards the
        // room and the app advances its read state to the newest message.
        const workerContainer = globalThis.navigator?.serviceWorker
        if (workerContainer?.addEventListener) {
          workerContainer.addEventListener('message', (event) => {
            if (event.data?.type !== 'MARK_ROOM_READ') return
            const roomId = String(event.data.roomId ?? '')
            if (roomId) Promise.resolve(instanceContext.chat.markRoomRead(roomId)).catch(() => {})
          })
        }

        const webPushSupported = () =>
          typeof globalThis.navigator?.serviceWorker !== 'undefined' &&
          typeof globalThis.PushManager !== 'undefined' &&
          typeof globalThis.Notification !== 'undefined'

        const webPermission = () => globalThis.Notification?.permission ?? 'denied'

        const supported = () => Boolean(nativeTarget()) || webPushSupported()

        const authHeaders = () => {
          const current = instanceContext.auth.getToken() ?? token
          return current ? { authorization: `Bearer ${current}` } : {}
        }

        /** Registers/updates the service worker and resolves its ready registration. */
        const registration = async ({ update = false } = {}) => {
          const container = globalThis.navigator?.serviceWorker
          if (!container) return null
          let registered = null
          try {
            registered = await container.register('/sw.js', {
              type: 'module',
              updateViaCache: 'none'
            })
            if (update) await registered?.update?.()
          } catch {}
          try {
            return registered ?? await container.ready
          } catch {
            return registered
          }
        }

        const subscriptionKeys = (subscription) => {
          const json = subscription?.toJSON?.() ?? {}
          return {
            endpoint: json.endpoint ?? subscription?.endpoint ?? null,
            p256dh: json.keys?.p256dh ?? subscription?.getKey?.('p256dh') ?? null,
            auth: json.keys?.auth ?? subscription?.getKey?.('auth') ?? null
          }
        }

        let currentPreviewUserId = null
        let currentWebPreviewSubscriptionId = null
        let previewPreferenceInitialized = false
        let previewPreferenceLast = true

        const currentUserId = () => instanceContext.auth.session()?.user_id ?? null
        const currentPreviewPreference = () =>
          instanceContext.preferences.get('app:notificationPreviews') !== false
        const currentPreviewLocale = () => instanceContext.i18n.getLocale()

        const getAccountSubscriptionId = async (userId) => {
          if (!userId) return null
          const raw = await instanceContext.secureStorage.get(previewAccountRecordId(userId))
          return typeof raw === 'string' && raw ? raw : null
        }

        const listWebSubscription = async () => {
          if (!instanceContext.auth.getToken() && !token) return { confirmed: false, id: null }
          try {
            const response = await fetch('/api/v1/users/me/push-subscriptions', {
              headers: authHeaders()
            })
            if (!response.ok) return { confirmed: false, id: null }
            const body = await response.json().catch(() => ({}))
            const rows = Array.isArray(body?.subscriptions) ? body.subscriptions : []
            const currentBrowser = browserId()
            const match = rows.find((row) =>
              (row?.platform === 'web' || row?.platform === 'desktop') &&
              row?.browser_id === currentBrowser
            )
            return { confirmed: true, id: match?.id ?? null }
          } catch {
            return { confirmed: false, id: null }
          }
        }

        const updateLocalPreviewMeta = async (patch) => {
          const userId = currentPreviewUserId ?? currentUserId()
          const subscriptionId = currentWebPreviewSubscriptionId ??
            (userId ? await getAccountSubscriptionId(userId) : null)
          if (!subscriptionId) return
          const current = await loadPreviewMeta(instanceContext.secureStorage, subscriptionId)
          await savePreviewMeta(instanceContext.secureStorage, subscriptionId, {
            enabled: patch.enabled ?? current?.enabled ?? currentPreviewPreference(),
            locale: patch.locale ?? current?.locale ?? currentPreviewLocale()
          })
        }

        const cleanupAccountPreview = async (userId) => {
          if (!userId) return
          const subscriptionId = await getAccountSubscriptionId(userId)
          if (subscriptionId) {
            await deletePreviewKeyRecord(instanceContext.secureStorage, subscriptionId)
            await deletePreviewMeta(instanceContext.secureStorage, subscriptionId)
            if (currentWebPreviewSubscriptionId === subscriptionId) {
              currentWebPreviewSubscriptionId = null
            }
          }
          await instanceContext.secureStorage.delete(previewAccountRecordId(userId))
        }

        const registerWebSubscription = async (subscription) => {
          await instanceContext.preferences.ready()
          const keys = subscriptionKeys(subscription)
          const userId = currentUserId()
          const browser = browserId()
          const accountId = userId ? await getAccountSubscriptionId(userId) : null
          let existingId = accountId
          const listed = await listWebSubscription()
          if (listed.confirmed) existingId = listed.id
          let keyRecord = existingId
            ? await loadPreviewKeyRecord(instanceContext.secureStorage, existingId)
            : null
          if (!keyRecord) keyRecord = await createPreviewKeyRecord()
          const enabled = currentPreviewPreference()
          const body = {
            platform: 'web',
            endpoint: keys.endpoint,
            p256dh: keys.p256dh,
            auth: keys.auth,
            browser_id: browser,
            user_agent: globalThis.navigator?.userAgent ?? null,
            device_id: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
            notification_preview_key: keyRecord.publicKey,
            notification_previews_enabled: enabled
          }
          const response = await fetch('/api/v1/users/me/push-subscriptions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...authHeaders() },
            body: JSON.stringify(body)
          })
          if (!response.ok) {
            const failureBody = await response.json().catch(() => ({}))
            const failure = new Error(
              failureBody?.error || `Push subscription failed with ${response.status}`
            )
            failure.status = response.status
            throw failure
          }
          const row = await response.json().catch(() => ({}))
          const subscriptionId = row?.id ?? null
          if (!subscriptionId) throw new Error('Push subscription response missing id')
          for (const staleId of new Set([accountId, existingId])) {
            if (!staleId || staleId === subscriptionId) continue
            await deletePreviewKeyRecord(instanceContext.secureStorage, staleId)
            await deletePreviewMeta(instanceContext.secureStorage, staleId)
          }
          await savePreviewKeyRecord(instanceContext.secureStorage, subscriptionId, keyRecord)
          await savePreviewMeta(instanceContext.secureStorage, subscriptionId, {
            enabled,
            locale: currentPreviewLocale()
          })
          if (userId) {
            await instanceContext.secureStorage.set(
              previewAccountRecordId(userId),
              subscriptionId
            )
          }
          currentWebPreviewSubscriptionId = subscriptionId
          return row
        }

        const reconcileWebPush = async () => {
          if (nativeTarget()) return
          if (!webPushSupported()) return
          const userId = currentUserId()
          if (!userId || readOptOut()) return
          if (webPermission() !== 'granted') return
          const ready = await registration({ update: true })
          if (!ready?.pushManager) return
          const subscription = await ready.pushManager.getSubscription()
          if (!subscription) return
          await instanceContext.preferences.ready()
          if (currentUserId() !== userId) return
          await registerWebSubscription(subscription)
        }

        let previewSyncGeneration = 0
        const initializeAccountPreviewSync = async (session) => {
          const generation = ++previewSyncGeneration
          const userId = session?.user_id ?? null
          const previous = currentPreviewUserId
          if (previous && previous !== userId) {
            previewPreferenceInitialized = false
            try {
              await cleanupAccountPreview(previous)
            } catch (error) {
              console.warn('Failed to clear notification preview key', error)
            }
          }
          currentPreviewUserId = userId
          if (!userId) {
            previewPreferenceInitialized = false
            currentWebPreviewSubscriptionId = null
            return
          }
          await instanceContext.preferences.ready()
          if (generation !== previewSyncGeneration) return
          previewPreferenceLast = currentPreviewPreference()
          previewPreferenceInitialized = true
          void reconcileWebPush().catch((error) => {
            console.warn('Failed to reconcile notification preview key', error)
          })
        }

        const unifiedPushServerUrl = async () => {
          const capabilities = await Promise.resolve(instanceContext.capabilities.get()).catch(() => null)
          return capabilities?.push_providers?.unifiedpush_server_url ?? null
        }

        const providerStatus = async () => {
          const target = nativeTarget()
          const platform = target ? target.platform : (webPushSupported() ? 'web' : null)
          if (!platform) return { available: false, platform: null, reason: 'unsupported', vapidKey: null, serverUrl: null }
          const capabilities = await Promise.resolve(instanceContext.capabilities.get()).catch(() => null)
          if (capabilities?.push_enabled === false) {
            return { available: false, platform, reason: 'server-disabled', vapidKey: null, serverUrl: null }
          }
          const providers = capabilities?.push_providers
          const providerKey = target?.transport === 'unifiedpush' ? 'unifiedpush' : platform
          if (providers && typeof providers === 'object' && providers[providerKey] === false) {
            return { available: false, platform, reason: 'provider-unavailable', vapidKey: null, serverUrl: providers?.unifiedpush_server_url ?? null }
          }
          if (target) {
            if (!(await nativePushAvailable())) {
              return {
                available: false,
                platform,
                reason: target.transport === 'unifiedpush' ? 'no-distributor' : 'native-unavailable',
                vapidKey: target.transport === 'unifiedpush' ? (capabilities?.push_vapid_public_key ?? null) : null,
                serverUrl: providers?.unifiedpush_server_url ?? null
              }
            }
            return {
              available: true,
              platform,
              reason: null,
              vapidKey: target.transport === 'unifiedpush' ? (capabilities?.push_vapid_public_key ?? null) : null,
              serverUrl: providers?.unifiedpush_server_url ?? null
            }
          }
          const vapidKey = capabilities?.push_vapid_public_key ?? null
          if (!vapidKey) return { available: false, platform, reason: 'provider-unavailable', vapidKey: null, serverUrl: null }
          return { available: true, platform, reason: null, vapidKey, serverUrl: null }
        }

        const api = {
          token: () => token,

          /** Ensures native listeners and the Android notification channel are initialized. */
          init() {
            initializeNative()
            return supported()
          },

          /** Subscribe to push status changes (enable/disable/error). */
          onStatusChange(callback, signal) {
            if (typeof callback !== 'function') return () => {}
            statusListeners.add(callback)
            const unsub = () => statusListeners.delete(callback)
            signal?.addEventListener?.('abort', unsub, { once: true })
            return unsub
          },

          /** Returns the current push state without prompting for permission. */
          async status() {
            const provider = await providerStatus()
            const target = nativeTarget()
            let permission = 'denied'
            if (provider.platform === 'web') permission = webPermission()
            else if (target?.transport === 'unifiedpush') {
              permission = await checkAndroidNotificationPermission(target.plugin)
              if (readNativePushState(nativeStorage())?.token) permission = 'granted'
            } else if (target) {
              permission = (await nativePushPermission(target.plugin)) ??
                (readNativePushState(nativeStorage())?.token ? 'granted' : 'default')
            }
            const current = provider.platform ? await api.subscription().catch(() => null) : null
            let serverMismatch = false
            if (target?.transport === 'unifiedpush' && provider.serverUrl) {
              const registration = await unifiedPushRegistration(target.plugin)
              if (registration?.endpoint) {
                try {
                  serverMismatch = new URL(registration.endpoint).origin !== new URL(provider.serverUrl).origin
                } catch {}
              }
            }
            let kind = 'disabled'
            if (!provider.platform || provider.reason === 'unsupported') kind = 'unsupported'
            else if (!provider.available) kind = 'unavailable'
            else if (permission === 'denied') kind = 'blocked'
            else if (current) kind = 'enabled'
            else if (lastError) kind = 'error'
            return {
              kind,
              supported: Boolean(provider.platform),
              platform: provider.platform,
              providerAvailable: provider.available,
              providerReason: provider.reason,
              serverUrl: provider.serverUrl,
              serverMismatch,
              permission,
              subscribed: Boolean(current),
              optOut: readOptOut(),
              error: lastError
            }
          },

          supported,

          permission() {
            const target = nativeTarget()
            if (target) return readNativePushState(nativeStorage())?.token ? 'granted' : 'default'
            return webPermission()
          },

          async requestPermission() {
            const target = nativeTarget()
            if (target?.transport === 'unifiedpush') {
              return (await requestAndroidNotificationPermission(target.plugin)) ? 'granted' : 'denied'
            }
            if (!globalThis.Notification) return 'denied'
            return globalThis.Notification.requestPermission()
          },

          /** VAPID public key advertised by the server, or null. */
          async vapidKey() {
            const capabilities = await instanceContext.capabilities.get()
            return capabilities?.push_vapid_public_key ?? null
          },

          /**
           * Registers the service worker and a Web Push subscription, then
           * stores it on the server. Returns null when unsupported/denied.
           */
          async subscribe() {
            lastError = null
            writeOptOut(false)
            const provider = await providerStatus()
            if (!provider.available) {
              lastError = provider.reason
              notifyStatus()
              return null
            }
            const target = nativeTarget()
            if (target) {
              try {
                if (target.transport === 'unifiedpush') {
                  const granted = await requestAndroidNotificationPermission(target.plugin)
                  if (!granted) {
                    lastError = 'permission-denied'
                    notifyStatus()
                    return null
                  }
                  await configureNativeCallUI(getActiveInstance() || globalThis.location?.origin || '')
                  const notificationPreviewKey = await ensureNotificationPreviewKey()
                  const vapidKey = provider.vapidKey ?? await api.vapidKey()
                  let registration = await unifiedPushRegistration(target.plugin)
                  if (!registration) {
                    registration = await registerUnifiedPush(target.plugin, vapidKey)
                  }
                  const response = await fetch('/api/v1/users/me/push-subscriptions', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...authHeaders() },
                    body: JSON.stringify(nativeSubscriptionBody({
                      platform: 'unifiedpush',
                      token: registration.endpoint,
                      endpoint: registration.endpoint,
                      p256dh: registration.p256dh,
                      auth: registration.auth,
                      notificationPreviewKey,
                      notificationPreviewsEnabled: instanceContext.preferences.get('app:notificationPreviews') !== false,
                      deviceId: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
                      userAgent: globalThis.navigator?.userAgent ?? null
                    }))
                  })
                  if (!response.ok) {
                    const body = await response.json().catch(() => ({}))
                    const failure = new Error(body?.error || `Push subscription failed with ${response.status}`)
                    failure.status = response.status
                    throw failure
                  }
                  const row = await response.json().catch(() => ({}))
                  writeNativePushState(nativeStorage(), {
                    token: registration.endpoint,
                    platform: 'unifiedpush',
                    subscriptionId: row.id ?? null
                  })
                  lastError = null
                  notifyStatus()
                  return row
                }
                const deviceToken = await requestNativeToken(target.plugin)
                if (!deviceToken) {
                  const denied = await nativePushPermission(target.plugin)
                  lastError = denied === 'denied' ? 'permission-denied' : 'permission-not-granted'
                  notifyStatus()
                  return null
                }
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
                    notificationPreviewsEnabled: instanceContext.preferences.get('app:notificationPreviews') !== false,
                    deviceId: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
                    userAgent: globalThis.navigator?.userAgent ?? null
                  }))
                })
                if (!response.ok) {
                  const body = await response.json().catch(() => ({}))
                  const failure = new Error(body?.error || `Push subscription failed with ${response.status}`)
                  failure.status = response.status
                  throw failure
                }
                const row = await response.json().catch(() => ({}))
                writeNativePushState(nativeStorage(), {
                  token: deviceToken,
                  platform: target.platform,
                  subscriptionId: row.id ?? null
                })
                lastError = null
                notifyStatus()
                return row
              } catch (error) {
                lastError = String(error?.message || error || 'push_subscription_failed')
                notifyStatus()
                throw error
              }
            }
            if (!webPushSupported()) return null
            try {
              if (await api.requestPermission() !== 'granted') {
                lastError = webPermission() === 'denied' ? 'permission-denied' : 'permission-not-granted'
                notifyStatus()
                return null
              }
              const applicationServerKey = provider.vapidKey ?? await api.vapidKey()
              if (!applicationServerKey) {
                lastError = 'provider-unavailable'
                notifyStatus()
                return null
              }

              const ready = await registration()
              if (!ready?.pushManager) {
                lastError = 'service-worker-unavailable'
                notifyStatus()
                return null
              }
              const subscription = await ready.pushManager.getSubscription() ??
                await ready.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: decodeBase64Url(applicationServerKey)
                })
              const row = await registerWebSubscription(subscription)
              lastError = null
              notifyStatus()
              return row
            } catch (error) {
              lastError = String(error?.message || error || 'push_subscription_failed')
              notifyStatus()
              throw error
            }
          },

          /** Revokes the server row and drops the browser subscription. */
          async unsubscribe() {
            writeOptOut(true)
            lastError = null
            const target = nativeTarget()
            if (target) {
              const current = readNativePushState(nativeStorage())
              if (current?.subscriptionId) {
                await fetch(`/api/v1/users/me/push-subscriptions/${encodeURIComponent(current.subscriptionId)}`, {
                  method: 'DELETE',
                  headers: authHeaders()
                }).catch(() => {})
              }
              if (target.transport === 'unifiedpush') {
                await unregisterUnifiedPush(target.plugin)
              } else if (typeof target.plugin?.unregister === 'function') {
                await Promise.resolve(target.plugin.unregister()).catch(() => {})
              }
              const removed = Boolean(current)
              clearNativePushState(nativeStorage())
              await resetNotificationPreviewKey()
              notifyStatus()
              return removed
            }
            const ready = await registration()
            const subscription = await ready?.pushManager?.getSubscription?.()
            if (!subscription) {
              notifyStatus()
              return false
            }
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
            const result = await subscription.unsubscribe()
            const userId = currentUserId()
            if (userId) {
              try {
                await cleanupAccountPreview(userId)
              } catch (error) {
                console.warn('Failed to clear notification preview key', error)
              }
            }
            notifyStatus()
            return result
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
              if (current?.token) return { endpoint: current.token, platform: current.platform }
              if (target.transport === 'unifiedpush') {
                const registration = await unifiedPushRegistration(target.plugin)
                if (registration) return { endpoint: registration.endpoint, platform: 'unifiedpush' }
              }
              return null
            }
            const container = globalThis.navigator?.serviceWorker
            const ready = (await container?.getRegistration?.()) ?? null
            const subscription = await ready?.pushManager?.getSubscription?.()
            return subscription ? subscriptionKeys(subscription) : null
          },

          /** Push messages and native actions forwarded to the app. */
          onNotification(callback, signal) {
            const target = nativeTarget()
            if (target?.transport === 'apns') {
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

        instanceContext.preferences.subscribe('app:notificationPreviews', (value) => {
          if (!previewPreferenceInitialized) return
          const enabled = value !== false
          if (enabled === previewPreferenceLast) return
          previewPreferenceLast = enabled
          void updateLocalPreviewMeta({ enabled }).catch((error) => {
            console.warn('Failed to store notification preview preference', error)
          })
          if (!instanceContext.auth.getToken() && !token) return
          void fetch('/api/v1/users/me/notification-previews', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ enabled })
          }).catch((error) => {
            console.warn('Failed to sync notification preview preference', error)
          })
        })

        instanceContext.i18n.subscribe(() => {
          void updateLocalPreviewMeta({ locale: currentPreviewLocale() }).catch((error) => {
            console.warn('Failed to store notification preview language', error)
          })
        })

        const initialSession = instanceContext.auth.session()
        void initializeAccountPreviewSync(initialSession)
        instanceContext.auth.onSessionChange((session) => {
          void initializeAccountPreviewSync(session)
        })

        const syncNativeSubscription = async (voipTokenOverride = null) => {
          const target = nativeTarget()
          const current = readNativePushState(nativeStorage())
          if (!target || !instanceContext.auth.getToken() || readOptOut()) return
          let registration = null
          if (target.transport === 'unifiedpush') {
            registration = await unifiedPushRegistration(target.plugin)
            if (!registration) return
          } else if (!current?.token) {
            return
          }
          const token = registration?.endpoint ?? current?.token
          try {
            await instanceContext.preferences.ready()
            await configureNativeCallUI(getActiveInstance() || globalThis.location?.origin || '')
            const voipToken = target.platform === 'ios'
              ? (voipTokenOverride ?? await getVoipToken())
              : null
            const previewKey = await ensureNotificationPreviewKey()
            if (!previewKey) {
              console.warn('Native notification preview key unavailable; registering without one')
            }
            const response = await fetch('/api/v1/users/me/push-subscriptions', {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...authHeaders() },
              body: JSON.stringify(nativeSubscriptionBody({
                platform: target.transport === 'unifiedpush' ? 'unifiedpush' : target.platform,
                token,
                endpoint: registration?.endpoint,
                p256dh: registration?.p256dh,
                auth: registration?.auth,
                notificationPreviewKey: previewKey,
                voipToken,
                notificationPreviewsEnabled: currentPreviewPreference(),
                deviceId: globalThis.localStorage?.getItem?.('atoll_device_id') ?? null,
                userAgent: globalThis.navigator?.userAgent ?? null
              }))
            })
            if (!response.ok) {
              console.warn('Failed to reconcile native push subscription', response.status)
              return
            }
            const row = await response.json().catch(() => ({}))
            writeNativePushState(nativeStorage(), {
              token,
              platform: target.transport === 'unifiedpush' ? 'unifiedpush' : target.platform,
              subscriptionId: row?.id ?? current?.subscriptionId ?? null
            })
          } catch (error) {
            console.warn('Failed to reconcile native push subscription', error?.message ?? error)
          }
        }

        const RECONCILE_THROTTLE_MS = 30_000
        let lastReconcileAt = 0
        let activeReconcile = null
        const reconcileActiveSubscriptions = async ({ throttle = false } = {}) => {
          if (throttle && Date.now() - lastReconcileAt < RECONCILE_THROTTLE_MS) return
          if (activeReconcile) return activeReconcile
          lastReconcileAt = Date.now()
          activeReconcile = (nativeTarget() ? syncNativeSubscription() : reconcileWebPush())
            .catch((error) => {
              console.warn('Failed to reconcile notification preview key', error)
            })
            .finally(() => { activeReconcile = null })
          return activeReconcile
        }

        // Native mobile: automatically request permission and register the
        // push subscription once a session exists, unless the user disabled
        // notifications in Settings. Existing native subscriptions are
        // reconciled so they pick up the current preview key and preference.
        const autoSubscribe = async () => {
          const target = nativeTarget()
          if (!target) return null
          if (readOptOut()) return null
          if (!instanceContext.auth.getToken()) return null
          if (target.transport === 'unifiedpush') {
            if (readNativePushState(nativeStorage())?.token || await unifiedPushRegistration(target.plugin)) {
              await syncNativeSubscription()
            }
            return null
          }
          if (readNativePushState(nativeStorage())?.token) {
            await syncNativeSubscription()
            return null
          }
          const provider = await providerStatus()
          if (!provider.available) {
            lastError = provider.reason
            notifyStatus()
            return null
          }
          try {
            return await api.subscribe()
          } catch {
            return null
          }
        }
        if (nativeTarget()) {
          instanceContext.auth.onSessionChange((session) => {
            if (session) void autoSubscribe()
          })
          void autoSubscribe()
          instanceContext.preferences.subscribe('app:notificationPreviews', () => {
            void syncNativeSubscription()
          })
          const target = nativeTarget()
          if (target.transport === 'apns') {
            onNativePushEvent(target.plugin, 'registration', (value) => {
              const nextToken = typeof value?.value === 'string' ? value.value : ''
              const current = readNativePushState(nativeStorage())
              if (!nextToken || !current?.token || nextToken === current.token) return
              if (!instanceContext.auth.getToken() || readOptOut()) return
              writeNativePushState(nativeStorage(), { ...current, token: nextToken })
              void (async () => {
                if (current.subscriptionId) {
                  try {
                    await fetch(`/api/v1/users/me/push-subscriptions/${encodeURIComponent(current.subscriptionId)}`, {
                      method: 'DELETE',
                      headers: authHeaders()
                    })
                  } catch {}
                }
                await syncNativeSubscription()
              })()
            })
            onNativeVoipToken((voipToken) => {
              void syncNativeSubscription(voipToken)
            })
          } else {
            onNativePushEvent(target.plugin, 'unifiedPushEndpoint', () => {
              if (!instanceContext.auth.getToken() || readOptOut()) return
              void (async () => {
                const current = readNativePushState(nativeStorage())
                const registration = await unifiedPushRegistration(target.plugin)
                if (!registration) return
                if (current?.subscriptionId && current.token !== registration.endpoint) {
                  try {
                    await fetch(`/api/v1/users/me/push-subscriptions/${encodeURIComponent(current.subscriptionId)}`, {
                      method: 'DELETE',
                      headers: authHeaders()
                    })
                  } catch {}
                }
                await syncNativeSubscription()
              })()
            })
          }
        }
        instanceContext.lifecycle.onForeground(() => {
          void reconcileActiveSubscriptions({ throttle: true })
        })
        globalThis.addEventListener?.('online', () => {
          void reconcileActiveSubscriptions({ throttle: true })
        })
        return api
      }
    }
  }
})
