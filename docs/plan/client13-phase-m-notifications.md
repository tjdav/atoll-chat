# Phase M — Notifications

**File:** `spec/phases/13-phase-m-notifications.md`
**Tasks:** 7
**Purpose:** Build the complete notification system: in-app banners for foreground events, push notifications for backgrounded/killed app states, native transports for iOS/Android/desktop, and the routing logic that decides which events trigger which notifications. When Phase M closes, users are notified of messages, mentions, and calls on every platform, even when the app is closed.
**Dependencies:** Phase L merged. Settings exposes notification preferences. All features that generate notifications exist (messages from Phase I, calls from Phase K).

**Scope note:** The plan originally projected 4 tasks for this phase. The actual scope is 7 tasks. Two tasks (V2-200 notification router, V2-201 notification permission flow) weren't in the original audit and represent a genuine gap discovered during planning. This is documented here for the record; the total task count grows by 2.

---

## 1. Phase outcome

When Phase M is done:

1. **Foreground, same room** — user is in the room viewing messages. New message arrives. No banner, no push — the message appears in the thread naturally.
2. **Foreground, different room** — user is in room A, message arrives in room B. In-app banner slides down from top of the detail panel. "Bob: Hey, are you there?" Tapping navigates to room B. Auto-dismisses after 5s. If it's a mention, "Bob mentioned you" with accent styling and does not auto-dismiss as aggressively.
3. **Backgrounded** — user is in another app. Message arrives. After 30 seconds of backgrounding, a push notification arrives on the device (via APNs on iOS, FCM on Android, Tauri notification on desktop). Tapping the notification opens the app to the correct room/message.
4. **Lock screen** — user's device is locked. Push notification appears on the lock screen with sender name and message preview (per `messagePreview` setting). Tapping unlocks (if applicable) and opens the app.
5. **App killed** — user has swiped the app away. Push notification still arrives. Tapping launches the app, restores state, navigates to the correct room/message.
6. **Mentions override mute** — message from a muted room normally doesn't notify. But if the message contains an @mention of the current user, a notification fires (per spec §18.2).
7. **Calls** — incoming call (from Phase K) uses a special CALL notification category with ringtone, high priority, and Accept/Decline actions on iOS/Android (CallKit and ConnectionService handle this natively; the router produces the push payload that triggers them).
8. **Reply inline** — on iOS and Android, the user can tap "Reply" on a message notification and type a response directly in the notification's inline composer. The reply is sent without opening the app.
9. **Mark as read** — on all platforms, the user can dismiss a notification and have the message marked as read. The unread badge updates.

Phase M replaces Phase F's notification stub and Phase K's incoming-call-only push with a general-purpose notification system.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — cross-platform webview parity. Confirms Service Worker availability per platform, Web Push permission model per platform, and any platform-specific push quirks.

From Phase C:

- **V2-04** — Preferences plugin (`_system:` notification preferences)
- **V2-03** — Sync plugin (read state updates)
- **V2-02b** — Secure storage (VAPID keys? no — VAPID is on the server)

From Phase D:

- **V2-36b** — Socket plugin (`socket.on()` for events, `socket.connected()` for state)

From Phase E-F:

- **V2-49** — Messenger shell (banner host slot)
- **V2-44** — Conversation list (unread badges)
- **V2-45** — Message thread (deep link target)

From Phase K:

- **V2-62** — Call plugin (`call.started` events)
- **V2-70, V2-71** — CallKit / ConnectionService (native call UI, wired in Phase K)

From Phase L:

- **V2-94** — Settings shell (Notifications section)
- **V2-95** — Notification preferences exposed (`_system:pushNotifications`, `_system:pushSound`, `_system:pushVibration`, `_system:messagePreview`, per-room overrides)

From Phase G:

- **V2-55** — Capacitor project (installed plugins: `@capacitor/push-notifications`)
- **V2-56** — Tauri project (installed plugins: `@tauri-apps/plugin-notification`)

From external:

- Server endpoints:
  - `POST /users/me/push-subscriptions` (register)
  - `DELETE /users/me/push-subscriptions/:id` (unregister)
  - `GET /users/me/push-subscriptions` (list)
- Capabilities: `push_vapid_public_key`, `calling`, `sessions_enabled`
- Server must send push notifications on message events (server-side integration; coordinate with server team if not yet implemented)
- Server push payload includes `room_id`, `sender_ref` (opaque), `notification_type`, `category`, and no plaintext message content
- iOS: APNs certificates and entitlements (installed in Phase G)
- Android: FCM project and `google-services.json` (installed in Phase G)
- Web: VAPID public key from capabilities

**Note:** The server sends `sender_ref` (truncated lookup token) instead of `sender_user_id` for privacy. The client resolves it to a display name via the chat plugin's cache. If not cached, shows "Someone".

---

## 3. Wave structure

**Wave 1** — Foundation (3 tasks, parallel):

- V2-50a Push plugin (interface + Web Push) — L
- V2-131 In-app banner — M
- V2-200 Notification router — L

**Wave 2** — Native transports (3 tasks, parallel, depends on Wave 1):

- V2-50b APNs transport (iOS) — M
- V2-50c FCM transport (Android) — M
- V2-50d Tauri notification transport (desktop) — S

**Wave 3** — Actions (1 task, depends on all transports):

- V2-132 Notification actions (reply, mark read, deep link) — M

---

## 4. Wave 1 — Foundation

---

### V2-50a Push plugin

**Size:** L
**Spec reference:** Client Spec §18.2 (Push notifications), §23 (Service Worker / Web Push)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── push/
│   │       ├── interface.js              (unified push interface)
│   │       ├── web.js                    (Web Push via service worker)
│   │       ├── categories.js             (notification category definitions)
│   │       └── permission.js             (permission flow)
│   ├── plugins/
│   │   └── push-plugin.js
│   └── service-worker.js                 (service worker entry point)
├── public/
│   └── service-worker.js                 (copy of the above; served at root)
```

**Requirements:**

1. **Unified push interface** — the plugin exposes a platform-agnostic interface:

   ```js
   interface PushPlugin {
     // Registration
     register(): Promise<{ subscriptionId: string }>
     unregister(): Promise<void>

     // Permission
     getPermission(): Promise<'granted' | 'denied' | 'default'>
     requestPermission(): Promise<'granted' | 'denied'>

     // Events from native layer
     onNotification(cb): () => void
     onAction(cb): () => void
     onSubscriptionChange(cb): () => void   // FCM/APNs token refresh

     // Category support
     supportsInlineReply(): boolean
   }
   ```

   Platform-specific transports (V2-50b/c/d) implement this interface. The plugin dispatches to the correct transport based on `platform.runtime`.

2. **Notification categories** — five categories per spec §18.2:

   ```js
   export const NOTIFICATION_CATEGORIES = {
     MESSAGE: 'message',           // Regular message in non-muted room
     MESSAGE_MUTED: 'message-muted', // Message in muted room (silent)
     MENTION: 'mention',           // @mention of current user (overrides mute)
     CALL: 'call',                 // Incoming call (handled by CallKit/ConnectionService)
     MEMBER_CHANGE: 'member-change' // Room membership change (silent)
   }
   ```

   Each category affects:
   - **Sound:** MESSAGE plays default; MESSAGE_MUTED and MEMBER_CHANGE are silent; MENTION plays default with a distinct accent; CALL plays ringtone.
   - **Priority:** CALL > MENTION > MESSAGE > MESSAGE_MUTED = MEMBER_CHANGE.
   - **Android channel:** each category has its own notification channel with distinct settings.
   - **Actions:** MESSAGE and MENTION support Reply and Mark as read; CALL supports Accept and Decline; others support only Tap.

3. **Permission flow:**

   **Web:**
   ```js
   async function requestPermission() {
     const permission = Notification.permission
     if (permission === 'granted') return 'granted'
     if (permission === 'denied') return 'denied'
     // 'default' — can request
     const result = await Notification.requestPermission()
     return result === 'granted' ? 'granted' : 'denied'
   }
   ```

   **Capacitor (iOS/Android):**
   ```js
   import { PushNotifications } from '@capacitor/push-notifications'
   async function requestPermission() {
     const result = await PushNotifications.requestPermissions()
     return result.receive === 'granted' ? 'granted' : 'denied'
   }
   ```

   **Tauri:**
   ```js
   import { isPermissionGranted, requestPermission } from '@tauri-apps/plugin-notification'
   async function requestPermission() {
     if (await isPermissionGranted()) return 'granted'
     return (await requestPermission()) === 'granted' ? 'granted' : 'denied'
   }
   ```

4. **Web Push implementation** — the service worker is where the browser-side logic lives:

   **`service-worker.js`:**
   ```js
   self.addEventListener('install', (event) => {
     self.skipWaiting()
   })

   self.addEventListener('activate', (event) => {
     event.waitUntil(self.clients.claim())
   })

   self.addEventListener('push', (event) => {
     const data = event.data?.json() ?? {}
     const { title, body, category, room_id, message_id, notification_id } = data

     event.waitUntil(
       self.registration.showNotification(title ?? 'Atoll Chat', {
         body: body ?? 'New message',
         icon: '/assets/icon-192.png',
         badge: '/assets/icon-monochrome.png',
         tag: notification_id ?? room_id,
         data: { room_id, message_id, category, notification_id },
         // Category-driven options
         silent: category === 'message-muted' || category === 'member-change',
         actions: category === 'message' || category === 'mention'
           ? [{ action: 'reply', title: 'Reply' }, { action: 'mark-read', title: 'Mark as read' }]
           : []
       })
     )
   })

   self.addEventListener('notificationclick', (event) => {
     event.notification.close()
     const data = event.notification.data

     if (event.action === 'mark-read') {
       event.waitUntil(fetch(`/api/v1/users/me/read-state`, {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({ room_id: data.room_id, last_read_message_id: data.message_id })
       }))
       return
     }

     if (event.action === 'reply') {
       // Web Push doesn't support inline reply UI; open the app
       // (Web notifications can't have text input)
       event.waitUntil(openApp(data))
       return
     }

     // Default action: open the app to the message
     event.waitUntil(openApp(data))
   })

   async function openApp(data) {
     const clients = await self.clients.matchAll({ type: 'window' })
     if (clients.length > 0) {
       const client = clients[0]
       client.postMessage({ type: 'navigate', roomId: data.room_id, messageId: data.message_id })
       return client.focus()
     }
     return self.clients.openWindow(`/app.html?rail=chat&detail=chat&id=${data.room_id}&messageId=${data.message_id}`)
   })
   ```

   **Subscription registration:**
   ```js
   async function registerWebPush(vapidPublicKey) {
     const registration = await navigator.serviceWorker.register('/service-worker.js')
     await navigator.serviceWorker.ready
     const subscription = await registration.pushManager.subscribe({
       userVisibleOnly: true,
       applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
     })

     // Send to server
     const { id } = await fetch('/api/v1/users/me/push-subscriptions', {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       body: JSON.stringify({
         platform: 'web',
         endpoint: subscription.endpoint,
         p256dh: arrayBufferToBase64(subscription.getKey('p256dh')),
         auth: arrayBufferToBase64(subscription.getKey('auth'))
       })
     }).then(r => r.json())

     return { subscriptionId: id, subscription }
   }
   ```

5. **Service worker registration** — must happen at app boot:
   ```js
   async function registerServiceWorker() {
     if (!('serviceWorker' in navigator)) return null
     return navigator.serviceWorker.register('/service-worker.js', { scope: '/' })
   }
   ```

   The SW is registered from the auth gate (before login) so that it's ready by the time the user is authenticated.

6. **Message routing from SW to app** — when a notification is clicked and the app is already open:
   - SW calls `client.postMessage({ type: 'navigate', roomId, messageId })`
   - The app listens for messages:
     ```js
     navigator.serviceWorker.addEventListener('message', (event) => {
       if (event.data.type === 'navigate') {
         router.navigate('chat', { id: event.data.roomId, messageId: event.data.messageId })
       }
     })
     ```

7. **VAPID key from capabilities** — read `capabilities.get().push_vapid_public_key` on boot. If absent, Web Push unavailable (server doesn't have it configured). Push plugin falls back to no-op.

8. **Subscription cleanup** — on logout, unregister:
   ```js
   async function unregister() {
     const registration = await navigator.serviceWorker.ready
     const subscription = await registration.pushManager.getSubscription()
     if (subscription) {
       await subscription.unsubscribe()
       await fetch(`/api/v1/users/me/push-subscriptions/${subscriptionId}`, { method: 'DELETE' })
     }
   }
   ```

9. **Expose via plugin context:**
   ```js
   {
     push: {
       register: () => Promise<{ subscriptionId }>,
       unregister: () => Promise<void>,
       getPermission: () => Promise<Permission>,
       requestPermission: () => Promise<Permission>,
       onNotification: (cb) => unsubscribe,
       onAction: (cb) => unsubscribe,
       supportsInlineReply: () => boolean,
       categories: NOTIFICATION_CATEGORIES
     }
   }
   ```

10. **Register plugin** in `coralite.config.js` after socket.

**Constraints:**

- Do not send the VAPID private key to the client. Only the public key goes in capabilities.
- Do not register for push without user consent. The permission flow gates registration.
- Do not show notifications for muted categories without user having explicitly enabled them.
- Do not attempt Web Push on browsers without Service Worker support (Safari pre-16.4).
- Do not store subscriptions locally beyond the session.

**Acceptance criteria:**

1. `push.getPermission()` returns current permission.
2. `push.requestPermission()` triggers the OS prompt.
3. `push.register()` creates a subscription on the server.
4. Sending a message triggers a push notification when the app is backgrounded.
5. Notification shows title, body, icon.
6. Notification category determines silent/actions.
7. Tapping notification opens the app to the correct room/message.
8. Mark-as-read action marks the message read.
9. Logout unregisters the subscription.
10. VAPID key from capabilities used correctly.
11. Service worker registers at auth gate load.
12. Message from SW routes to app when open.

**Verification steps:**

```bash
pnpm test:batch notifications --grep "push plugin web"
# Playwright:
#   - grant permission → assert subscription registered
#   - send message from B while A backgrounded → assert notification
#   - tap notification → assert app opens to room
#   - mark read → assert unread badge cleared
```

**Out of scope:**

- Native transports (V2-50b/c/d)
- Notification router (V2-200)
- In-app banner (V2-131)
- Notification actions inline reply (V2-132)

**Notes for future readers:**

Web Push is the most complex web platform feature in the app. It requires a service worker, a VAPID subscription, server-side push delivery, and handling notifications while the app is closed.

The service worker is a separate execution context. It has no DOM, no access to `store`, no plugin contexts. It only knows what's in the push payload. This is why the push payload contains everything the SW needs (title, body, room_id, message_id, category).

The server never sees plaintext message content (E2EE). This means the push payload from the server contains only metadata (sender_ref, room_id, message_id, category). The SW can't show the actual message text — it shows a generic "New message" or resolves sender_ref via a cache if the app is running. In practice, this means web push notifications are less rich than native ones (which can run the app to decrypt).

Actually, this is a critical point: the server can't include message content in the push because it's E2EE. The notification shows "Bob sent a message" (with Bob's sender_ref resolved via cache if possible) rather than the message text. Users see "New message from Bob" on lock screen.

If the app is running (foreground or backgrounded), the socket delivers the decrypted message before/alongside the push, and the notification can be richer. But when the app is killed, only the push is available, so the notification is metadata-only.

Native pushes (APNs, FCM) have the same limitation — the server can't decrypt. Some apps solve this by having the client pre-decrypt and cache "the last N messages" so the SW can show the last message. But that requires the SW to access decrypted content, which we don't do for security.

Decision: web push notifications show "New message" or "Bob sent a message" (using sender_ref). Native pushes (APNs/FCM) with E2EE are similar. This is honest — we can't show plaintext in pushes because the server can't decrypt.

The `mark-read` action is a clever workaround. The user can quickly dismiss notifications without opening the app. The server processes the read state update from the SW. This is a privacy-preserving way to clear notifications.

---

### V2-131 In-app banner

**Size:** M
**Spec reference:** Client Spec §18.1 (In-app banner)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── notifications/
│           ├── notification-banner.html
│           └── notification-banner-host.html
```

**Requirements:**

1. **`<notification-banner-host>`** — the container that renders the current banner:

   ```html
   <template id="notification-banner-host">
     <div class="banner-host" ref="host">
       <!-- Active banner rendered here -->
     </div>
   </template>
   ```

   Behavior:
   - Listens to the router's notification queue (`store.notifications.activeBanner`)
   - When a new banner arrives, renders it
   - Only one banner at a time — new banners queue

2. **`<notification-banner>`** — the actual banner UI:

   ```html
   <template id="notification-banner">
     <div class="banner" role="status" data-category="{{ category }}" data-dismissing="{{ dismissing }}">
       <div class="banner-icon">
         <ui-profile user-id="{{ senderId }}" size="sm"></ui-profile>
       </div>
       <div class="banner-content">
         <span class="banner-title">{{ title }}</span>
         <span class="banner-body">{{ body }}</span>
       </div>
       <div class="banner-actions">
         <button ref="openBtn" class="banner-open">{{ openLabel }}</button>
         <button ref="dismissBtn" class="banner-dismiss" aria-label="{{ dismissLabel }}">
           <ui-icon name="close" size="xs"></ui-icon>
         </button>
       </div>
     </div>
   </template>
   ```

3. **Placement:**
   - Desktop: top of detail panel (below header, above thread)
   - Mobile: top of screen below status bar safe-area
   - Uses `floating.open('toast', ...)` with a custom "banner" positioning that anchors to the top of the detail panel

   Actually, this shouldn't use `floating.toast` because toast types are anchored to triggers. The banner is a fixed-position overlay at the top of the panel. Use CSS positioning within the `<notification-banner-host>`:

   ```css
   .banner-host {
     position: absolute;
     top: calc(var(--header-height) + var(--safe-area-inset-top) + var(--space-2));
     left: 50%;
     transform: translateX(-50%);
     z-index: var(--z-toast);
     max-width: min(480px, calc(100% - var(--space-4) * 2));
     pointer-events: none;
   }

   .banner-host > * {
     pointer-events: auto;
   }
   ```

4. **Animation:**
   - Enter: slide down from -100% + fade in (120ms)
   - Exit: slide up to -100% + fade out (80ms)
   - Respects `prefers-reduced-motion: reduce` (instant)

5. **Categories affect appearance:**

   - **message:** Default. Accent border. 5s auto-dismiss.
   - **mention:** Accent background. Bolder text ("X mentioned you"). 10s auto-dismiss (or until dismissed).
   - **call:** Red accent. Different icon (phone). No auto-dismiss.
   - **member-change:** Subtle, muted. 5s auto-dismiss.

6. **Multiple banners** — if more arrive while one is showing:
   - Queue in `store.notifications.bannerQueue`
   - Current banner finishes (auto-dismiss or manual) before next shows
   - Max 5 banners in queue; older ones dropped

7. **Interaction:**
   - Tap banner → navigates to room/message, dismisses banner
   - Open button (may be redundant with tap on banner) → same
   - Dismiss button → dismisses without navigating
   - Swipe up on mobile → dismisses
   - Escape key → dismisses (desktop)

8. **Mute behavior:**
   - Banners fire for messages from non-muted rooms always (when user is in a different room)
   - Banners fire for mentions in muted rooms (mention overrides mute)
   - Banners do NOT fire for regular messages in muted rooms

9. **`<notification-banner-host>`** renders via `store.notifications.activeBanner`. Set by V2-200 (notification router).

10. **i18n keys:**
    - `notification_banner_open` — "Open"
    - `notification_banner_dismiss` — "Dismiss"
    - `notification_banner_mention` — "{name} mentioned you"
    - `notification_banner_message` — "{name}: {preview}"
    - `notification_banner_call` — "{name} is calling"

**Constraints:**

- Do not use `floating.open` — the banner is a fixed-position overlay, not a floating surface.
- Do not show more than one banner at a time.
- Do not auto-dismiss mentions or calls.
- Do not show banners for the current room (user is already there).
- Do not show banners for muted rooms (except mentions).

**Acceptance criteria:**

1. Banner appears at top of detail panel on new message (different room).
2. Auto-dismisses after 5s.
3. Mention banner has different styling and 10s timeout.
4. Call banner has red accent and no timeout.
5. Tap navigates to room.
6. Dismiss button dismisses.
7. Swipe-up dismisses on mobile.
8. Multiple banners queue.
9. Animation respects reduced motion.
10. Passes `@axe-core/playwright`.
11. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch notifications --grep "banner"
# Playwright:
#   - send message from B while A in different room → assert banner
#   - wait 5s → assert banner gone
#   - send mention → assert mention banner styling
#   - tap banner → assert navigation
```

**Out of scope:**

- Push notifications (V2-50a-d)
- Notification routing logic (V2-200)
- Inline reply from banner (not supported — reply requires opening the room)

**Notes for future readers:**

The in-app banner is the user's first signal that something happened outside their current context. It's less intrusive than a full-screen alert, more visible than a subtle badge.

The distinction between message and mention banners is important. A mention is a direct call for your attention — the banner should be more prominent, stay longer, and clearly say "you were mentioned." A regular message is informational — quieter, shorter-lived.

Call banners being non-dismissible is deliberate. An incoming call is time-sensitive. If the banner auto-dismissed, the user might miss it. The red accent + no timeout signals urgency.

The queue mechanism prevents banner spam during busy periods. If 10 messages arrive in 2 seconds, the user sees them sequentially, not all at once. Maximum 5 in queue prevents unbounded accumulation.

The banner is positioned via CSS, not `floating.open`. This is deliberate — floating is for interactive surfaces anchored to triggers. The banner is a fixed-position overlay that doesn't need positioning logic.

---

### V2-200 Notification router

**Size:** L
**Spec reference:** Client Spec §18.2 (Push notifications — app state matrix)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── notifications/
│   │       ├── router.js                (routing decisions)
│   │       ├── app-state.js             (foreground/background detection)
│   │       └── preferences.js           (per-room notification settings)
│   └── plugins/
│       └── notification-router-plugin.js
```

**Requirements:**

1. **App state detection** — the router needs to know:
   - Is the app foregrounded?
   - Is the user in the room where the event happened?
   - Is the WebSocket connected?
   - How long has the app been backgrounded?

   ```js
   class AppStateTracker {
     constructor({ lifecycle, router: routerPlugin, store }) {
       this.lifecycle = lifecycle
       this.router = routerPlugin
       this.store = store
       this.state = {
         foreground: true,
         backgroundedAt: null,
         currentRoom: null
       }

       lifecycle.onBackground(() => {
         this.state.foreground = false
         this.state.backgroundedAt = Date.now()
       })

       lifecycle.onForeground(() => {
         this.state.foreground = true
         this.state.backgroundedAt = null
       })

       // Track current room via router
       routerPlugin.subscribe((route) => {
         this.state.currentRoom = route.detail === 'chat' ? route.id : null
       })
     }

     getState() {
       return {
         foreground: this.state.foreground,
         backgroundedFor: this.state.backgroundedAt
           ? Date.now() - this.state.backgroundedAt
           : 0,
         currentRoom: this.state.currentRoom
       }
     }
   }
   ```

2. **Notification routing logic** — for each incoming event, decide what to do:

   ```js
   function routeNotification(event, { appState, store, preferences }) {
     const { type, roomId, messageId, senderId, mentions, isMention } = event
     const current = appState.getState()

     // 1. Skip if user initiated (own messages don't notify)
     if (senderId === store.currentUser.id) return null

     // 2. Skip if message is from a blocked user
     if (store.blockedUsers.has(senderId)) return null

     // 3. Check room mute status
     const roomPrefs = preferences.getRoomPrefs(roomId)
     const isMuted = roomPrefs.muted === true ||
                     (roomPrefs.mutedUntil && roomPrefs.mutedUntil > Date.now())
     const isMention = mentions?.includes(store.currentUser.id)

     // 4. Mentions override mute
     const bypassMute = isMention

     // 5. Skip if muted and not a mention
     if (isMuted && !bypassMute) {
       return {
         category: 'message-muted',
         shouldShowBanner: false,
         shouldShowPush: false  // Muted rooms don't push
       }
     }

     // 6. Skip if user is currently viewing this room (and foregrounded)
     const isInRoom = current.foreground && current.currentRoom === roomId
     if (isInRoom) {
       return null  // Message appears in thread naturally
     }

     // 7. Determine category
     const category = isMention ? 'mention'
                     : type === 'call' ? 'call'
                     : type === 'member-change' ? 'member-change'
                     : 'message'

     // 8. Determine presentation based on app state
     const shouldShowBanner = current.foreground && !isInRoom
     const shouldShowPush =
       !current.foreground && current.backgroundedFor > 30000

     return {
       category,
       shouldShowBanner,
       shouldShowPush,
       payload: { roomId, messageId, senderId, isMention }
     }
   }
   ```

3. **The 30-second backgrounding rule** — a message arriving 5 seconds after backgrounding is not pushed. The user just left the app; they might come back immediately. After 30 seconds of backgrounding, the user is likely doing something else, and a push is warranted.

   ```js
   const shouldShowPush =
     !current.foreground && current.backgroundedFor > 30000
   ```

4. **Event subscriptions** — the router subscribes to all notification-generating events:

   ```js
   client({ signal, socket, store, router, preferences, push, lifecycle }) {
     const appState = new AppStateTracker({ lifecycle, router, store })

     function handleEvent(event) {
       const decision = routeNotification(event, { appState, store, preferences })
       if (!decision) return

       if (decision.shouldShowBanner) {
         queueBanner(decision)
       }

       if (decision.shouldShowPush) {
         triggerPush(decision)
       }
     }

     socket.on('message.new', (e) => handleEvent({
       type: 'message',
       roomId: e.room_id,
       messageId: e.id,
       senderId: e.sender_user_id,
       mentions: e.target_user_ids,  // per message payload
       isMention: e.target_user_ids?.includes(store.currentUser.id)
     }), { signal })

     socket.on('call.started', (e) => handleEvent({
       type: 'call',
       roomId: e.room_id,
       messageId: e.call_id,
       senderId: e.initiator_id
     }), { signal })

     socket.on('room.member_added', (e) => handleEvent({
       type: 'member-change',
       roomId: e.room_id,
       senderId: e.user_id
     }), { signal })
   }
   ```

5. **Banner queue management:**
   ```js
   function queueBanner(decision) {
     const banner = {
       id: crypto.randomUUID(),
       category: decision.category,
       roomId: decision.payload.roomId,
       messageId: decision.payload.messageId,
       senderId: decision.payload.senderId,
       isMention: decision.payload.isMention,
       createdAt: Date.now()
     }

     const queue = store.notifications.bannerQueue ?? []
     if (queue.length >= 5) {
       queue.shift()  // Drop oldest
     }

     actions.updateNotifications(store, {
       bannerQueue: [...queue, banner],
       activeBanner: store.notifications.activeBanner ?? banner
     })

     if (!store.notifications.activeBanner) {
       actions.updateNotifications(store, { activeBanner: banner })
     }

     // Set up auto-dismiss
     scheduleBannerDismiss(banner)
   }

   function scheduleBannerDismiss(banner) {
     const duration = banner.category === 'mention' ? 10000
                    : banner.category === 'call' ? Infinity
                    : 5000
     if (duration === Infinity) return

     setTimeout(() => {
       dismissBanner(banner.id)
     }, duration)
   }

   function dismissBanner(bannerId) {
     const queue = store.notifications.bannerQueue ?? []
     const next = queue.find(b => b.id !== bannerId)
     actions.updateNotifications(store, {
       bannerQueue: queue.filter(b => b.id !== bannerId),
       activeBanner: next ?? null
     })
   }
   ```

6. **Push trigger** — server-side push already has the message routed via capability; the router decides whether to fire a client-triggered push (for platforms where the app pushes):

   ```js
   async function triggerPush(decision) {
     // The server sends push on message events already.
     // We're just triggering on native platforms where we need to display
     // the notification. On web, the SW receives the push from the server.
     
     // On Capacitor/Tauri, the push is delivered natively. The router here
     // is just for the case where the app pushed to itself (rare).
     
     // In practice: no-op on all platforms in v1
     // Server-side push is the source
   }
   ```

   **Correction:** the router's job is mostly banner routing. Push is server-triggered via standard push channels (Web Push VAPID, APNs, FCM). The router doesn't need to trigger push — the server does it based on the user being registered for push and the message being a candidate.

   But: server can't know the user's app state (foreground/backgrounded) or per-room mute. The server pushes based on message arrival; the client's push handler decides whether to display.

   **Revised flow:**
   - Server sends push for every message (or per-room mute settings the server knows)
   - Client's push plugin receives the push
   - On receipt, the router checks: is the app in the foreground? Is the user in this room? → if yes, suppress the notification (let the banner handle it)
   - On web: the SW decides; if app is open, SW sends message to app; if closed, SW shows notification
   - On native: the OS shows the notification; the app can't suppress it once shown

   For native, the suppression happens server-side: the client tells the server "I'm foregrounded in room X" via a lightweight presence signal, and the server skips push for that room. Presence is normally refused per spec, but this specific signal is allowed for notification suppression.

   Wait, this conflicts with the presence refusal.

   **Better approach:** the server always sends the push. The OS shows it. If the user is in the room and the app is foreground, the notification appears but is harmless — the user sees the message twice (once in the thread, once as a notification). This is annoying but simple.

   **Even better:** use `Notification` API's `silent` and `tag` options. Native pushes can include a silent category. When the app is foregrounded and in the room, the notification payload includes `silent: true` and no content. The OS doesn't show anything.

   For v1, we accept the minor annoyance: foreground users in the same room may see duplicate notification briefly. Users learn to dismiss notifications quickly.

   Actually, iOS/Android have foreground notification suppression by default — when the app is in the foreground, push notifications are NOT shown unless the app explicitly asks for it. Capacitor's `PushNotifications` plugin respects this. So the OS handles suppression automatically.

   For web: the SW decides whether to show. If the app is open, SW can skip showing the notification (send message to app instead).

   **Final approach:**
   - Router handles banners (foreground, different room)
   - Server triggers push
   - Native OS suppresses push when app is foreground
   - SW suppresses push when app is open (sends message to app instead)
   - No client-triggered push

7. **Per-room notification preferences:**

   ```js
   function getRoomPrefs(roomId) {
     // Room-scoped preferences: preferences.get(`room:${roomId}:notifications`)
     return {
       muted: preferences.get(`room:${roomId}:muted`) ?? false,
       mutedUntil: preferences.get(`room:${roomId}:mutedUntil`),
       sound: preferences.get(`room:${roomId}:sound`) ?? null,  // null = use global
       vibration: preferences.get(`room:${roomId}:vibration`) ?? null
     }
   }
   ```

   Preferences module wraps these reads. Cached per room to avoid repeated async reads.

8. **Expose via plugin context:**
   ```js
   {
     notificationRouter: {
       route: (event) => decision,
       dismissBanner: (bannerId) => void,
       activeBanner: () => Banner | null
     }
   }
   ```

9. **Register plugin** in `coralite.config.js` after socket and push.

**Constraints:**

- Do not show banners for the current room (user is already there).
- Do not show banners for muted rooms (except mentions).
- Do not show banners for own messages.
- Do not show banners for blocked users.
- Do not send client-triggered pushes — server is authoritative.
- Do not add client-side presence signals (spec refuses presence).

**Acceptance criteria:**

1. Foreground, same room → no banner, no push.
2. Foreground, different room → banner shows.
3. Foreground, different room, muted → no banner.
4. Foreground, different room, muted, mention → banner shows.
5. Backgrounded < 30s → no push.
6. Backgrounded > 30s → push delivered by server.
7. Blocked user → no notification.
8. Own message → no notification.
9. Banner queue max 5.
10. Auto-dismiss timing per category.
11. Mention overrides mute.

**Verification steps:**

```bash
pnpm test:batch notifications --grep "router"
# Playwright:
#   - simulate all scenarios via direct calls
#   - assert correct routing decisions
#   - assert banner queue behavior
```

**Out of scope:**

- Push delivery itself (V2-50a-d)
- Banner UI (V2-131)
- Native notification display (OS handles)

**Notes for future readers:**

The notification router is the "brain" of notifications. It decides when a user should be alerted, based on context.

The 30-second rule is a UX convention. It's not in the spec explicitly, but it matches common patterns. Users who briefly background the app (checking a notification, switching apps momentarily) don't want a redundant push.

Mentions overriding mute is a deliberate exception. A muted room is quiet — but an @mention means "I need you." The banner fires even if the room is muted.

The prohibition against client-triggered push is architectural. The server must be the source of push notifications because:
1. The app may not be running when a message arrives
2. The SW must receive the push to show a notification
3. Native OS push must come from APNs/FCM

The client can only decide what to display — not whether push is sent.

Native OS notification suppression (when app is foreground) handles the "don't show duplicate" case on iOS/Android without any client code. This is why the router doesn't need to suppress push on native.

For web, the SW can suppress. This is the one platform where we need the router to coordinate with the SW.

---

## 5. Wave 2 — Native transports

---

### V2-50b APNs transport (iOS)

**Size:** M
**Spec reference:** Client Spec §18.2 (Push notifications — iOS), §19.1 (Capacitor)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── push/
│           └── apns.js                  (iOS native push bridge)
```

**Requirements:**

1. **Capacitor Push Notifications plugin** — use `@capacitor/push-notifications` (installed in Phase G):

   ```js
   import { PushNotifications } from '@capacitor/push-notifications'

   async function registerAPNs() {
     const permission = await PushNotifications.requestPermissions()
     if (permission.receive !== 'granted') {
       return { granted: false }
     }

     await PushNotifications.register()

     const token = await new Promise((resolve, reject) => {
       PushNotifications.addListener('registration', (t) => resolve(t.value))
       PushNotifications.addListener('registrationError', (err) => reject(err))
     })

     return { granted: true, token }
   }
   ```

2. **Token upload** — the device token must be registered with the server:

   ```js
   async function registerWithServer(token) {
     const { id } = await fetch('/api/v1/users/me/push-subscriptions', {
       method: 'POST',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/json'
       },
       body: JSON.stringify({
         platform: 'ios',
         push_token: token,
         device_id: platform.getDeviceId()
       })
     }).then(r => r.json())

     return { subscriptionId: id }
   }
   ```

3. **Incoming push handling** — `PushNotifications.addListener('pushNotificationReceived')` fires when the app is foregrounded:

   ```js
   PushNotifications.addListener('pushNotificationReceived', (notification) => {
     const { data } = notification
     // data contains { notification_type, category, room_id, message_id, sender_ref }
     if (data.category === 'call') {
       // CallKit handles this via VoIP push; ignore here
       return
     }
     // Foreground push — dispatch to router for banner
     router.route({ type: 'push', ...data })
   })
   ```

4. **Notification action handling** — see V2-132.

5. **Notification categories** — declare APNs categories matching our spec:

   ```js
   PushNotifications.addListener('registration', async (token) => {
     // iOS requires categories to be declared for action buttons
     // This is typically set in AppDelegate.swift or via UNUserNotificationCenter
     // Capacitor's plugin handles this through iOS configuration
   })
   ```

   Categories (`MESSAGE`, `MENTION`, `CALL`, etc.) are declared in `ios/App/App/AppDelegate.swift` or via the Capacitor plugin's iOS config. See V2-132 for full category/action setup.

6. **Badge management** — iOS shows an app badge count:

   ```js
   async function updateBadge(unreadCount) {
     await PushNotifications.setBadgeCount?.({ count: unreadCount })
     // Or use a custom native bridge for iOS
   }
   ```

   The count is `store.unreadCounts` summed across rooms.

7. **Silent push** — iOS can send "content-available" pushes that wake the app to fetch new data without showing a notification. Used for message sync when app is backgrounded.

   Server-side configuration. Client handles via `pushNotificationActionPerformed` when the app is launched from a silent push.

8. **Token refresh** — iOS device tokens can change. Capacitor's plugin fires `registration` again when the token refreshes. Re-upload to server.

9. **Expose via push plugin context** — APNs is one transport of the unified push interface. The push plugin dispatches to `apns.js` when `platform.platform === 'ios'`.

**Constraints:**

- Do not use standard APNs for call invitations. CallKit requires VoIP push (separate topic, Phase K).
- Do not push message content — server can't decrypt.
- Do not show notifications when the app is foregrounded for the current room.
- Do not request permission repeatedly — once granted, it's granted.

**Acceptance criteria:**

1. Permission request on first push-capable action.
2. Device token uploaded to server.
3. Token refresh re-uploads to server.
4. Push notifications arrive when app is backgrounded.
5. Foreground push dispatches to router.
6. Silent pushes wake the app for sync.
7. Badge count updates with unread total.
8. Logout unregisters the token.

**Verification steps:**

```bash
# Simulator (limited — can't receive real APNs)
xcrun simctl push <device> chat.atoll.client payload.apns

# Physical device required for full test
# 1. Install on device with proper signing
# 2. Send message from another device
# 3. Verify notification on lock screen / notification center
```

**Out of scope:**

- VoIP push (Phase K, V2-70)
- Notification actions (V2-132)
- Rich notifications with images (v1.1)

**Notes for future readers:**

APNs is Apple's push notification service. It's the only way to reach iOS users when the app isn't running.

The device token is not a user identifier — it's a device identifier that Apple provides. Apple doesn't know the user; it just routes the push to the device. The server maps the token to the user.

Token refresh happens on iOS updates, reinstalls, or occasionally for no apparent reason. The app must handle `registration` events to re-upload the token.

Foreground push notification display: iOS suppresses notification UI by default when the app is in the foreground. The app's `pushNotificationReceived` handler fires instead. This is why the router can dispatch foreground pushes to banners without worrying about duplicate notifications — the OS handles it.

Silent pushes (content-available: 1) wake the app without showing UI. Used for state sync, message delivery to backgrounded apps. iOS throttles silent pushes (max ~3 per hour per device), so they're not reliable for frequent sync.

Notification categories (UNNotificationCategory) define what action buttons appear. Categories are declared in the app's iOS config. `MESSAGE` category has Reply and Mark as read actions; `CALL` category has Accept and Decline.

---

### V2-50c FCM transport (Android)

**Size:** M
**Spec reference:** Client Spec §18.2 (Push notifications — Android), §19.1 (Capacitor)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── push/
│           └── fcm.js                   (Android native push bridge)
```

**Requirements:**

1. **Capacitor Push Notifications plugin** — same as APNs but for Android:

   ```js
   import { PushNotifications } from '@capacitor/push-notifications'

   async function registerFCM() {
     const permission = await PushNotifications.requestPermissions()
     if (permission.receive !== 'granted') {
       return { granted: false }
     }

     await PushNotifications.register()

     const token = await new Promise((resolve, reject) => {
       PushNotifications.addListener('registration', (t) => resolve(t.value))
       PushNotifications.addListener('registrationError', (err) => reject(err))
     })

     return { granted: true, token }
   }
   ```

2. **Token upload** — same as APNs, with `platform: 'android'`:

   ```js
   body: JSON.stringify({
     platform: 'android',
     push_token: token,
     device_id: platform.getDeviceId()
   })
   ```

3. **Android notification channels** — Android 8.0+ requires notification channels:

   ```js
   // Channels are typically created in MainActivity.java
   // Or via PushNotifications.createChannel (Capacitor API)
   await PushNotifications.createChannel({
     id: 'messages',
     name: 'Messages',
     description: 'Message notifications',
     importance: 4,  // IMPORTANCE_HIGH
     visibility: 1,  // VISIBILITY_PUBLIC
     sound: 'default',
     vibration: true
   })

   await PushNotifications.createChannel({
     id: 'mentions',
     name: 'Mentions',
     description: 'When someone mentions you',
     importance: 5,  // IMPORTANCE_MAX
     visibility: 1,
     sound: 'mention_sound',
     vibration: true
   })

   await PushNotifications.createChannel({
     id: 'calls',
     name: 'Calls',
     description: 'Incoming calls',
     importance: 5,
     visibility: 1,
     sound: 'ringtone',
     vibration: true,
     lights: true
   })

   await PushNotifications.createChannel({
     id: 'silent',
     name: 'Silent',
     description: 'Messages in muted rooms',
     importance: 2,  // IMPORTANCE_LOW
     visibility: 1,
     sound: null,
     vibration: false
   })
   ```

   Channel IDs are referenced in push payloads from the server.

4. **Incoming push handling** — Android behavior differs based on app state:

   - **Foreground:** `pushNotificationReceived` fires, OS doesn't show notification by default
   - **Backgrounded:** OS shows notification in notification tray
   - **Killed:** OS shows notification, tap launches app

   ```js
   PushNotifications.addListener('pushNotificationReceived', (notification) => {
     const { data } = notification
     if (data.category === 'call') {
       // ConnectionService handles this via FCM; ignore here
       return
     }
     router.route({ type: 'push', ...data })
   })

   PushNotifications.addListener('pushNotificationActionPerformed', (event) => {
     const { data } = event.notification
     const actionId = event.actionId
     // See V2-132 for full action handling
   })
   ```

5. **Android foreground service** — for backgrounded sync (not calls, which have their own service):

   Not needed for push. FCM delivers even when the app is killed. Push wakes the app for the notification.

6. **FCM data vs notification payloads:**

   - **Notification payload:** OS shows automatically, tap opens app
   - **Data payload:** App handles via `onMessageReceived` (or Capacitor's `pushNotificationReceived`)

   For our use case:
   - Regular messages: notification payload (server includes title/body) + data payload (for deep link)
   - Calls: VoIP-like FCM data payload (handled by ConnectionService)
   - Silent sync: data-only payload

   Server must send both, or data-only with fallback.

7. **Doze mode and battery optimization** — Android may delay pushes in Doze mode (deep sleep). High-priority FCM messages bypass Doze:

   ```json
   {
     "android": {
       "priority": "high"
     }
   }
   ```

   Server-side configuration. Client doesn't control this.

8. **Badge management** — Android badges via notification number or specific launcher APIs. Capacitor's plugin handles badge automatically from notification count.

9. **Token refresh** — FCM tokens can rotate. Handle re-registration.

10. **Expose via push plugin context** — same as APNs, dispatches to `fcm.js` when `platform.platform === 'android'`.

**Constraints:**

- Do not use FCM for calls — ConnectionService uses FCM data payloads, handled by Phase K's V2-71, not this task.
- Do not create channels outside the app lifecycle (channels persist; don't spam).
- Do not use importance: 5 for regular messages (too aggressive; reserve for mentions and calls).

**Acceptance criteria:**

1. Permission requested on first push-capable action.
2. Device token uploaded to server.
3. Notification channels created with correct settings.
4. Push notifications arrive when backgrounded.
5. Foreground push dispatches to router.
6. Tap notification opens app to room.
7. Token refresh re-uploads.
8. Logout unregisters.
9. High-priority pushes wake app from Doze.

**Verification steps:**

```bash
# Emulator
npx cap run android
adb shell am broadcast -a com.google.android.c2dm.intent.RECEIVE --es message "..."

# Physical device required for full test
```

**Out of scope:**

- ConnectionService call handling (Phase K, V2-71)
- Notification actions (V2-132)
- Custom notification layouts (v1.1)

**Notes for future readers:**

FCM is Firebase Cloud Messaging. It's Google's push notification service for Android. Like APNs, it's device-token-based.

Android notification channels are mandatory since Android 8.0. Each channel has its own settings (sound, vibration, importance). Users can mute individual channels in Android system settings — this is a user-facing feature, not something we control.

The channel strategy:
- `messages` — regular messages, importance HIGH
- `mentions` — @mentions, importance MAX, distinct sound
- `calls` — incoming calls, importance MAX, ringtone
- `silent` — muted room messages that still notify (rare; usually we don't notify)

Server-side FCM payloads must include the channel ID:
```json
{
  "notification": {
    "channel_id": "messages"
  }
}
```

Without this, Android uses the default channel (or fails on newer Android).

Foreground vs background handling on Android: `pushNotificationReceived` fires in both cases, but the OS shows the notification automatically in background. Apps can customize via `PushNotifications` plugin's `presentationOptions` or by using data-only pushes with custom notification display code.

For v1, use the standard notification payload approach (OS handles display). Custom notification UI (rich media, custom layout) is v1.1.

Doze mode is Android's battery saver. It defers background work including push delivery. High-priority FCM messages bypass Doze for a limited time window. This is why message pushes use high priority — otherwise, users would see delayed notifications.

---

### V2-50d Tauri notification transport (desktop)

**Size:** S
**Spec reference:** Client Spec §18.2 (Push notifications — desktop), §19.2 (Tauri)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── push/
│           └── tauri.js                 (Tauri notification bridge)
```

**Requirements:**

1. **Tauri notification plugin** — use `@tauri-apps/plugin-notification` (installed in Phase G):

   ```js
   import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'

   async function getPermission() {
     return (await isPermissionGranted()) ? 'granted' : 'default'
   }

   async function requestPushPermission() {
     const result = await requestPermission()
     return result === 'granted' ? 'granted' : 'denied'
   }
   ```

2. **No server registration needed** — desktop apps run continuously. The app doesn't need server push; it uses the socket to receive events and the Tauri notification API to display them locally.

   **Difference from mobile:**
   - Mobile: app can be killed → server push needed to wake it
   - Desktop: app typically runs continuously → socket delivers events → app shows notification

   But what if the desktop app is closed? No notification (Tauri apps don't have a background daemon by default; the user must have the app running).

   If the user wants notifications while the app is closed, they need a background service — not standard for Tauri. Documented as limitation.

3. **Notification display:**

   ```js
   async function showNotification({ title, body, category, roomId, messageId }) {
     if (!(await isPermissionGranted())) return

     sendNotification({
       title,
       body,
       sound: category === 'message' ? 'default' : 'none',
       // Tauri notification options vary by platform
     })
   }
   ```

4. **Click handling:**

   Tauri's notification plugin doesn't have built-in click handlers in v1. Workaround: register a global event listener that catches the app being brought to focus:

   ```js
   import { getCurrentWindow } from '@tauri-apps/api/window'
   const window = getCurrentWindow()

   window.onFocusChanged(({ payload: focused }) => {
     if (focused) {
       // App brought to focus — check for pending notification actions
     }
   })
   ```

   For v1, clicking a desktop notification brings the app to focus (OS default). The app can't distinguish "clicked notification for room A" vs "clicked notification for room B" — it just becomes foreground. This is a Tauri limitation.

   **v1.1 improvement:** use a Tauri event channel to pass notification click data. Requires Tauri plugin enhancements.

5. **Categories on desktop:**
   - MESSAGE: default sound
   - MENTION: default sound with different title ("X mentioned you")
   - CALL: ringtone (requires a ringtone file in Tauri resources)
   - MESSAGE_MUTED, MEMBER_CHANGE: no sound

6. **Badge/dock icon:**
   - macOS: `app.dock.setBadge()` (via Tauri window API)
   - Windows: taskbar overlay icon (via Tauri)
   - Linux: notification count (launcher-dependent)

   Minimal support in v1: macOS only.

7. **Expose via push plugin context** — same interface. Dispatches to `tauri.js` when `platform.runtime === 'tauri'`.

8. **Router integration** — on desktop, the notification router (V2-200) calls `push.onNotification` (which fires from the local trigger, not a server push). The router is the source of notifications on desktop.

   ```js
   // In router (V2-200), when app is backgrounded and message arrives:
   if (shouldShowPush && platform.runtime === 'tauri') {
     push.showNotification({ title, body, category, roomId, messageId })
   }
   ```

   The Tauri notification transport is a thin wrapper over `sendNotification`.

**Constraints:**

- Do not register with server push (no token needed).
- Do not attempt custom notification layouts — Tauri's plugin is minimal.
- Do not rely on click callbacks — Tauri v1 doesn't support them.
- Desktop notifications only show when the app is running (foregrounded or backgrounded). Closed app = no notifications.

**Acceptance criteria:**

1. Permission requested on first notification.
2. Notifications display on macOS, Windows, Linux.
3. Category affects sound and appearance.
4. Clicking notification brings app to focus (OS default).
5. Router triggers notifications on backgrounded state.
6. Badge updates on macOS.
7. Passes with Tauri notification plugin.

**Verification steps:**

```bash
# On macOS/Windows/Linux
pnpm tauri dev
# Send message from another client
# Assert notification appears
# Click notification → assert app focus
```

**Out of scope:**

- Background service for closed-app notifications (v1.1)
- Custom notification layouts (Tauri plugin limitation)
- Click routing to specific rooms (OS default behavior only)

**Notes for future readers:**

Desktop push is fundamentally different from mobile push. Mobile apps need server push to reach the user when the app is killed. Desktop apps typically run continuously, so the socket delivers events directly.

The Tauri notification plugin is a thin wrapper. It doesn't support the rich features of APNs/FCM (action categories, inline reply, etc.). It shows a title and body with an optional sound.

For a desktop app, this is adequate. Users see "Bob: New message" and click to focus the app. They can then navigate to the message themselves.

The limitation is honest: closed app = no notification. Users who want mobile-like notifications on desktop need to leave the app running (minimized, in the background). Some users prefer this; others want the app fully closable.

Future improvement (v1.1): background daemon that keeps the socket connection open even when the app is closed. Complex to build; not needed for v1.

The dock badge on macOS is a nice touch. It shows unread count without any notification popping. `app.dock.setBadge(String(count))`.

For Windows and Linux, badges are less consistent (launcher-dependent). macOS is the primary target.

---

## 6. Wave 3 — Actions

---

### V2-132 Notification actions

**Size:** M
**Spec reference:** Client Spec §18.2 (Notification actions)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── push/
│           └── actions.js               (unified action handling)
├── ios/
│   └── App/
│       └── App/
│           └── NotificationCategories.swift  (iOS categories)
├── android/
│   └── app/
│       └── src/main/
│           └── java/
│               └── chat/atoll/client/
│                   └── NotificationActionsReceiver.java
```

**Requirements:**

1. **Notification actions** — three actions per spec §18.2:

   | Action | iOS | Android | Web | Desktop |
   |---|---|---|---|---|
   | Reply inline | ✅ | ✅ | ❌ | ❌ |
   | Mark as read | ✅ | ✅ | ✅ | ❌ |
   | Tap (deep link) | ✅ | ✅ | ✅ | ✅ |

   Web and desktop don't support inline reply (browser/OS limitation). Desktop doesn't support mark-read either (Tauri plugin limitation).

2. **iOS categories** — declared in `NotificationCategories.swift`:

   ```swift
   import UserNotifications

   func registerNotificationCategories() {
     let replyAction = UNTextInputNotificationAction(
       identifier: "reply",
       title: "Reply",
       options: [],
       textInputButtonTitle: "Send",
       textInputPlaceholder: "Message..."
     )

     let markReadAction = UNNotificationAction(
       identifier: "mark-read",
       title: "Mark as read",
       options: []
     )

     let messageCategory = UNNotificationCategory(
       identifier: "MESSAGE",
       actions: [replyAction, markReadAction],
       intentIdentifiers: [],
       options: []
     )

     let mentionCategory = UNNotificationCategory(
       identifier: "MENTION",
       actions: [replyAction, markReadAction],
       intentIdentifiers: [],
       options: [.customDismissAction]
     )

     let callCategory = UNNotificationCategory(
       identifier: "CALL",
       actions: [
         UNNotificationAction(identifier: "decline", title: "Decline", options: [.destructive]),
         UNNotificationAction(identifier: "accept", title: "Accept", options: [.foreground])
       ],
       intentIdentifiers: [],
       options: [.customDismissAction]
     )

     UNUserNotificationCenter.current().setNotificationCategories([
       messageCategory,
       mentionCategory,
       callCategory
     ])
   }
   ```

   Called from `AppDelegate.applicationDidFinishLaunching`.

   **Server must include the category in the APNs payload:**
   ```json
   {
     "aps": {
       "alert": { "title": "Bob", "body": "New message" },
       "category": "MESSAGE",
       "mutable-content": 1
     },
     "room_id": "r_abc",
     "message_id": "m_xyz",
     "sender_ref": "..."
   }
   ```

3. **Android notification actions** — declared in `MainActivity.java` or via Capacitor:

   ```java
   // When building the notification (server-side or in-app)
   NotificationCompat.Builder builder = new NotificationCompat.Builder(this, "messages")
       .setSmallIcon(R.drawable.ic_notification)
       .setContentTitle("Bob")
       .setContentText("New message")
       .setCategory(NotificationCompat.CATEGORY_MESSAGE);

   // Reply action (inline)
   RemoteInput remoteInput = new RemoteInput.Builder("reply_text")
       .setLabel("Reply")
       .build();
   Intent replyIntent = new Intent(this, NotificationActionsReceiver.class);
   replyIntent.setAction("REPLY");
   replyIntent.putExtra("room_id", roomId);
   replyIntent.putExtra("message_id", messageId);
   PendingIntent replyPendingIntent = PendingIntent.getBroadcast(
       this, 0, replyIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
   );
   NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
       R.drawable.ic_reply, "Reply", replyPendingIntent
   ).addRemoteInput(remoteInput).build();
   builder.addAction(replyAction);

   // Mark as read action
   Intent readIntent = new Intent(this, NotificationActionsReceiver.class);
   readIntent.setAction("MARK_READ");
   readIntent.putExtra("room_id", roomId);
   readIntent.putExtra("message_id", messageId);
   PendingIntent readPendingIntent = PendingIntent.getBroadcast(
       this, 1, readIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
   );
   builder.addAction(R.drawable.ic_check, "Mark as read", readPendingIntent);
   ```

4. **`NotificationActionsReceiver.java`** — handles action clicks:

   ```java
   public class NotificationActionsReceiver extends BroadcastReceiver {
       @Override
       public void onReceive(Context context, Intent intent) {
           String action = intent.getAction();
           String roomId = intent.getStringExtra("room_id");
           String messageId = intent.getStringExtra("message_id");

           if ("REPLY".equals(action)) {
               Bundle results = RemoteInput.getResultsFromIntent(intent);
               if (results != null) {
                   String replyText = results.getCharSequence("reply_text").toString();
                   // Send reply to server
                   NotificationReplyService.sendReply(context, roomId, replyText);
                   // Update notification
                   NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                   manager.cancel(messageId.hashCode());
               }
           } else if ("MARK_READ".equals(action)) {
               NotificationReadService.markRead(context, roomId, messageId);
               NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
               manager.cancel(messageId.hashCode());
           }
       }
   }
   ```

5. **Inline reply flow:**

   **iOS:**
   1. User taps Reply on notification
   2. iOS shows inline text input
   3. User types and taps Send
   4. iOS calls `userNotificationCenter(_:didReceive:withCompletionHandler:)` with a `UNTextInputNotificationResponse`
   5. App delegate routes the response to the JS layer
   6. JS sends the reply via the normal message send flow (encrypt, POST)
   7. Completion handler fires

   **AppDelegate.swift:**
   ```swift
   func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
       let userInfo = response.notification.request.content.userInfo
       let roomId = userInfo["room_id"] as? String
       let messageId = userInfo["message_id"] as? String

       if let textResponse = response as? UNTextInputNotificationResponse {
           let text = textResponse.userText
           NotificationCenter.default.post(
               name: .notificationReply,
               object: nil,
               userInfo: ["room_id": roomId, "message_id": messageId, "text": text]
           )
       } else if response.actionIdentifier == "mark-read" {
           NotificationCenter.default.post(
               name: .notificationMarkRead,
               object: nil,
               userInfo: ["room_id": roomId, "message_id": messageId]
           )
       } else if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
           NotificationCenter.default.post(
               name: .notificationTap,
               object: nil,
               userInfo: ["room_id": roomId, "message_id": messageId]
           )
       }

       completionHandler()
   }
   ```

   **Note:** inline reply from a killed app requires the app to launch in background. The message send path works because encryption can happen in background (MLS state is loaded from SQLite). Once the reply is sent, the app can go back to background.

6. **`actions.js`** — unified handling:

   ```js
   class NotificationActions {
     constructor({ push, router, auth, call }) {
       this.push = push
       this.router = router
       this.auth = auth
       this.call = call
     }

     async handleAction(action, data) {
       switch (action) {
         case 'reply':
           await this.handleReply(data)
           break
         case 'mark-read':
           await this.handleMarkRead(data)
           break
         case 'tap':
           await this.handleTap(data)
           break
         case 'accept-call':
           await this.call.accept(data.callId)
           break
         case 'decline-call':
           await this.call.decline(data.callId)
           break
       }
     }

     async handleReply({ roomId, messageId, text }) {
       // Send the message via normal flow (encrypt, POST)
       // Works even when app was launched in background from notification
       await sendMessage({ roomId, text, replyTo: messageId })
     }

     async handleMarkRead({ roomId, messageId }) {
       await fetch('/api/v1/users/me/read-state', {
         method: 'POST',
         headers: { 'Authorization': `Bearer ${this.auth.getSession().sessionToken}` },
         body: JSON.stringify({ room_id: roomId, last_read_message_id: messageId })
       })
       // Clear local unread
       actions.clearUnread(store, roomId)
     }

     async handleTap({ roomId, messageId }) {
       // Navigate to room and scroll to message
       router.navigate('chat', { id: roomId, messageId })
     }
   }
   ```

7. **Event wiring** — the push plugin's `onAction` fires actions from native. Wire in the plugin init:

   ```js
   client({ push, signal }) {
     const actions = new NotificationActions({ push, router, auth, call })
     
     const unsub = push.onAction(({ action, data }) => {
       actions.handleAction(action, data)
     })
     signal.addEventListener('abort', unsub)
   }
   ```

8. **Web notification actions** — the SW handles these directly (from V2-50a). Web doesn't have inline reply but supports Mark as read.

9. **Tauri** — no action support (plugin limitation). Only Tap works (OS default: focus window).

10. **Notification dismissal on read** — when the user reads a message (via any flow), any notification for that message is dismissed:

    ```js
    // When read state advances
    function onMessageRead(roomId, messageId) {
      // Dismiss any notification for this message
      if (platform.runtime === 'capacitor') {
        PushNotifications.removeDeliveredNotifications?.({
          notifications: [{ id: messageId }]
        })
      }
      // On web, the SW handles this via close()
    }
    ```

11. **i18n keys:** no user-facing strings (actions are OS-provided labels).

**Constraints:**

- Do not attempt inline reply on web or desktop — no OS support.
- Do not fail silently if the reply action fails — retry via outbox.
- Do not send the reply if the app can't decrypt (no MLS state) — show a notification "Open app to reply".
- Do not misuse notification IDs — they must match the message IDs for dismissal to work.

**Acceptance criteria:**

1. iOS notification shows Reply and Mark as read actions.
2. Android notification shows Reply and Mark as read actions.
3. Inline reply sends the message without opening the app.
4. Mark as read clears unread badge.
5. Tap opens the app to the correct room.
6. Call notifications show Accept/Decline.
7. Reply works from killed app state (background launch).
8. Web supports mark-read (no inline reply).
9. Desktop only supports tap (focus window).
10. Notification dismisses after action.

**Verification steps:**

```bash
# iOS Simulator (limited)
xcrun simctl push <device> chat.atoll.client message-payload.apns
# Interact with notification via simulator
# Note: inline reply works in simulator for standard notifications

# Android Emulator
adb shell am broadcast ...  # trigger notification
# Interact with notification via emulator

# Physical devices required for full verification
```

**Out of scope:**

- Custom notification layouts (v1.1)
- Rich media in notifications (v1.1)
- Notification grouping (multiple messages from one room as a stack — v1.1)

**Notes for future readers:**

Inline reply is a powerful UX feature. Users see a message notification, tap Reply, type a response, and send — without opening the app. The app may not even be running; the OS wakes it briefly to handle the action.

The critical requirement: the reply must be sent even when the app is backgrounded. This means:
1. The app must be launchable to a minimal state (MLS state loads from SQLite)
2. The encryption must work without full UI initialization
3. The outbox must process the reply even before the UI is shown

This is why the app has a fast boot path. When launched from a notification action, it skips the full boot and just loads what it needs.

Notification IDs must match message IDs for dismissal to work correctly. iOS/Android dismiss notifications by ID. If we use random IDs, dismissing on read fails.

Call notifications use different actions (Accept/Decline) because calls are urgent. Accept joins the call; Decline ends the call.

Tauri's limitation (no click routing, no actions) is a real constraint. Desktop users get less rich notifications. This is honest — the plugin doesn't support it. Future Tauri versions may improve.

---

## 7. Phase acceptance criteria

The phase is complete when:

1. All 7 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase M section documenting:
   - Push transports per platform
   - Notification categories and their configuration
   - App state matrix (foreground/backgrounded/killed)
   - VAPID key from capabilities
   - Per-room notification preferences (`room:<id>:muted`, etc.)
   - Action support matrix (Reply: iOS/Android only; Mark-read: iOS/Android/Web; Tap: all)
3. Feature checklist against Client Spec §18:
   - §18.1 In-app banner ✅ (V2-131)
   - §18.2 Push notifications (all platforms) ✅ (V2-50a-d)
   - Push actions (Reply, Mark as read, Tap) ✅ (V2-132)
   - Delivery matrix per app state ✅ (V2-200)
4. End-to-end tests pass:
   - Foreground same room → no notification
   - Foreground different room → banner appears
   - Muted room → no banner (except mentions)
   - Backgrounded > 30s → push arrives
   - Killed app → push arrives, tap opens
   - Mention overrides mute → banner appears
   - Call notification shows Accept/Decline
   - Reply inline (iOS, Android)
   - Mark as read clears badge
   - Tap navigates to room
5. All Playwright tests pass (web platform).
6. Native tests pass on iOS Simulator and Android Emulator.
7. `pnpm --filter @atoll/app build` succeeds for all six platforms.
8. `@axe-core/playwright` passes on banner.
9. Physical device tests:
   - iOS: real APNs push received
   - Android: real FCM push received
   - Desktop: Tauri notification on macOS, Windows, Linux
10. No regressions to earlier phases.
11. Notification permission prompt appears once per user (not repeated).
12. Service worker registers successfully on web.

---

## 8. What this unlocks

- **The app notifies users everywhere.** Foreground banners, backgrounded pushes, killed app pushes — all work.
- **Users are never silent.** Even when the app is closed, incoming messages, mentions, and calls trigger notifications.
- **Cross-platform consistency.** The same notification semantics across web, iOS, Android, and desktop.
- **Extensions inherit the system.** Extensions that need to notify (via Phase N) use the same push plugin interface. Future bot notifications (v2) use the same.
- **Phase N (Extensions)** can proceed. Extensions get the notification system for free.
- **Phase O (Security)** — biometric security prompts can use notifications for emergency wipe triggers.
- **Phase P (Platform)** — final native integration is complete when Phase P wires biometrics and emergency wipe. Push and CallKit are already here.
- **Phase Q (Build)** — the app is fully ready for packaging.
- **v1.1 features** — richer notifications (images, custom layouts, notification grouping) build on this foundation.

**The app now has every user-facing feature except those deferred to v1.1.** What remains is final integration, build pipelines, and deployment.

---

## 9. Deferred from this phase

- **Richer notifications with images** — v1.1. Notifications would embed sender avatar or message preview image.
- **Notification grouping (stack)** — v1.1. Multiple messages from one room stack as a single notification.
- **Desktop click routing to specific rooms** — v1.1. Tauri plugin limitation; requires custom plugin.
- **Desktop action buttons** — v1.1. Same limitation.
- **Silent push throttling optimization** — v1.1. Better handling of iOS's silent push limit.
- **Notification history** — v1.1. A "Notifications" section showing past notifications.
- **Custom sounds per room** — v1.1. Currently global sound setting.
- **Notification scheduling** — not in spec.
- **Do Not Disturb integration** — respects OS DND automatically; no custom integration.
- **Notification badges beyond dock/taskbar** — limited to what the OS supports.
- **Rich preview text in push** — v1.1. Server can't decrypt; would need client pre-decryption (security tradeoff).

---

**End of Phase M.**

---

## Ready for Phase N?

Say "yes" and I'll write `14-phase-n-extensions.md`. This phase builds the extension system: `@atoll/extend` SDK analysis (V2-V-17), the extension registry, extension command registration, extension declarative settings, extension authoring guide, and the local message dismissal extension. Roughly 4 tasks plus the SDK verification report. When Phase N is done, third-party extensions can be authored, registered, and used across the app.

## User

Yes

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: SW read-state token; Android REPLY_FROM_NOTIFICATION.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Service worker `public/sw.js` handles `MARK_AS_READ` and reads the session token from IndexedDB via
  `secure-storage-swi.js` before posting to `/api/v1/users/me/read-state`.
- Android inline replies bridge through `REPLY_FROM_NOTIFICATION` to JS via
  `registerInlineReplyHandler(callback, signal)`.
- Notification router exposes the four categories with their borders and auto-dismiss durations
  (5s / 10s / never / 5s).
- The §4.10 banner and §4.11 toast components remain in `@atoll/ui`; wiring them to the router is
  remaining UI work.
