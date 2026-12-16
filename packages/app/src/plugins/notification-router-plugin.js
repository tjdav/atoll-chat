import { definePlugin } from 'coralite'

/**
 * Level 3, position 28 - notification dispatch.
 *
 * Routes incoming notifications: suppressed when they are blocked, muted, the
 * sender is the user, or the matching chat is focused; shown as an in-app
 * banner while foregrounded (queued, max 5, auto-dismissed); pushed to the
 * transport while backgrounded.
 */
export default definePlugin({
  name: 'notificationRouter',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ route: () => null })
  },
  client: {
    context: async (_pluginContext) => {
      const { playNotificationAlert } = await import('../lib/notifications/alert.js')
      const MAX_BANNERS = 5
      const AUTO_DISMISS_MS = 5000
      // A push only makes sense once the user is likely doing something else.
      const BACKGROUND_PUSH_DELAY_MS = 30_000

      const categories = Object.freeze({
        message: { border: 'standard', durationMs: AUTO_DISMISS_MS },
        mention: { border: 'accent', durationMs: 10_000 },
        call: { border: 'danger', durationMs: null },
        'member-change': { border: 'muted', durationMs: AUTO_DISMISS_MS }
      })

      let queue = []
      const listeners = new Set()
      const timers = new Map()

      const notify = () => {
        for (const listener of listeners) listener([...queue])
      }

      const remove = (id) => {
        const timer = timers.get(id)
        if (timer) clearTimeout(timer)
        timers.delete(id)
        const next = queue.filter((banner) => banner.id !== id)
        if (next.length === queue.length) return false
        queue = next
        notify()
        return true
      }

      const enqueue = (notification, category) => {
        const id = notification.id ?? `notification-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
        const banner = { ...notification, id, category }
        queue = [...queue, banner].slice(-MAX_BANNERS)
        for (const dropped of [...timers.keys()]) {
          if (!queue.some((item) => item.id === dropped)) remove(dropped)
        }
        const duration = categories[category]?.durationMs
        if (duration) {
          timers.set(id, setTimeout(() => remove(id), duration))
          timers.get(id)?.unref?.()
        }
        notify()
        return banner
      }

      return (instanceContext) => {
        // Sound and vibration follow their settings (default on).
        const alertFor = (category) => playNotificationAlert({
          category,
          soundEnabled: instanceContext?.preferences?.get?.('app:notificationSound') !== false,
          vibrationEnabled: instanceContext?.preferences?.get?.('app:notificationVibration') !== false
        })

        return {
        categories: () => categories,
        banners: () => [...queue],
        onChange: (callback, signal) => {
          listeners.add(callback)
          const unsub = () => listeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },
        dismiss: (id) => remove(id),
        clear: () => {
          for (const timer of timers.values()) clearTimeout(timer)
          timers.clear()
          queue = []
          notify()
        },

        /**
         * Shows a banner without routing it through mute/focus checks. Used for
         * app-generated notices (membership changes, extension `notify`).
         *
         * @param {{ id?: string, roomId?: string, title?: string, body?: string,
         *   message?: string, category?: string }} notification
         */
        show(notification = {}) {
          const banner = { ...notification }
          if (!banner.title && banner.message) banner.title = banner.message
          if (!banner.title) banner.title = 'Notification'
          alertFor(banner.category ?? 'message')
          return enqueue(banner, banner.category ?? 'message')
        },

        /**
         * Decides what to do with a notification.
         *
         * @param {{ id?: string, roomId?: string, senderUserId?: string, category?: string }} notification
         * @param {{ appState?: 'foreground'|'background', backgroundedForMs?: number,
         *   activeRoomId?: string | null, mutedRooms?: string[], blockedSenders?: string[],
         *   ownUserId?: string | null }} [context]
         * @returns {{ action: 'suppress'|'banner'|'push', reason?: string, banner?: object }}
         */
        route(notification, context = {}) {
          const {
            appState = 'foreground',
            backgroundedForMs = 0,
            activeRoomId = null,
            mutedRooms = [],
            blockedSenders = [],
            ownUserId = null
          } = context

          if (!notification) return { action: 'suppress', reason: 'empty' }
          // The user can turn notifications off entirely (default on).
          if (instanceContext?.preferences?.get?.('app:desktopNotifications') === false) {
            return { action: 'suppress', reason: 'notifications-off' }
          }
          if (notification.senderUserId && blockedSenders.includes(notification.senderUserId)) {
            return { action: 'suppress', reason: 'blocked' }
          }
          if (ownUserId && notification.senderUserId === ownUserId) {
            return { action: 'suppress', reason: 'own' }
          }
          // Mentions override a mute (client spec §18); a fully silent
          // setting is not modelled yet.
          if (notification.roomId && mutedRooms.includes(notification.roomId) && notification.category !== 'mention') {
            return { action: 'suppress', reason: 'muted' }
          }
          if (appState === 'foreground' && activeRoomId && notification.roomId === activeRoomId) {
            return { action: 'suppress', reason: 'focused' }
          }
          if (appState === 'foreground') {
            const category = notification.category ?? 'message'
            alertFor(category)
            return { action: 'banner', banner: enqueue(notification, category) }
          }
          // The 30-second background rule: right after backgrounding the user
          // may come back, so do not push yet.
          if (backgroundedForMs < BACKGROUND_PUSH_DELAY_MS) {
            return { action: 'suppress', reason: 'recently-backgrounded' }
          }
          return { action: 'push' }
        },

        present: (notification) => ({
          ...notification,
          style: categories[notification?.category ?? 'message']
        })
        }
      }
    }
  }
})
