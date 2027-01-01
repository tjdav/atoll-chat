import { readSecret, readSessionToken } from './secure-storage-swi.js'
import {
  decryptNotificationPreview,
  fallbackNotificationCopy,
  formatCallPreview,
  formatMessagePreview,
  previewIsFresh
} from './notification-preview-sw.js'
import { installMediaStreamWorker } from './media-stream-sw.js'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
  if (event.data?.type === 'CLAIM_CLIENTS') event.waitUntil(self.clients.claim())
})

installMediaStreamWorker(self)

const GIGAEDGE_CACHE = 'gigaedge-assets-v1'
const GIGAEDGE_PREFIX = '/vendor/gigaedge/'
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith(GIGAEDGE_PREFIX)) return
  event.respondWith((async () => {
    const cache = await caches.open(GIGAEDGE_CACHE)
    const cached = await cache.match(event.request)
    if (cached) return cached
    const response = await fetch(event.request)
    if (response.ok) await cache.put(event.request, response.clone()).catch(() => {})
    return response
  })())
})

const PREVIEW_KEY_PREFIX = 'notification_preview_key:'
const PREVIEW_META_PREFIX = 'notification_preview_meta:'

function previewDiagnostic(kind, reason) {
  console.warn('[notification-preview]', reason, { kind })
}

async function notificationPreviewCopy(payload) {
  const kind = payload?.type === 'message'
    ? 'message'
    : payload?.type === 'call'
      ? 'call'
      : null
  if (!kind) return null
  const mode = typeof payload.mode === 'string' ? payload.mode : 'voice'
  const subscriptionId = typeof payload.subscription_id === 'string' ? payload.subscription_id : ''
  const roomId = typeof payload.room_id === 'string' ? payload.room_id : ''
  let meta = null
  if (!subscriptionId) {
    previewDiagnostic(kind, 'missing-subscription')
  } else {
    const rawMeta = await readSecret(`${PREVIEW_META_PREFIX}${subscriptionId}`)
    if (!rawMeta) {
      previewDiagnostic(kind, 'missing-meta')
    } else {
      try { meta = JSON.parse(rawMeta) } catch {
        meta = null
        previewDiagnostic(kind, 'malformed-meta')
      }
    }
  }
  const locale = meta?.locale ?? globalThis.navigator?.language ?? 'en'
  const fallback = fallbackNotificationCopy(kind, { mode, locale })
  const generic = { title: fallback.title, body: fallback.body }
  if (meta?.enabled !== true || !subscriptionId || !roomId) {
    if (meta?.enabled === true && !roomId) previewDiagnostic(kind, 'missing-room')
    return generic
  }
  const encrypted = typeof payload.encrypted_payload === 'string' ? payload.encrypted_payload : ''
  if (!encrypted) {
    previewDiagnostic(kind, 'missing-ciphertext')
    return generic
  }
  const targetId = kind === 'message'
    ? (typeof payload.preview_id === 'string' ? payload.preview_id : '')
    : (typeof payload.call_id === 'string' ? payload.call_id : '')
  if (!targetId) {
    previewDiagnostic(kind, 'missing-target')
    return generic
  }
  try {
    const rawKey = await readSecret(`${PREVIEW_KEY_PREFIX}${subscriptionId}`)
    if (!rawKey) {
      previewDiagnostic(kind, 'missing-key')
      return generic
    }
    let record = null
    try { record = JSON.parse(rawKey) } catch { record = null }
    if (!record?.privateJwk) {
      previewDiagnostic(kind, 'invalid-key-record')
      return generic
    }
    const preview = await decryptNotificationPreview(record.privateJwk, encrypted, {
      kind,
      subscriptionId,
      targetId,
      roomId,
      mode: kind === 'call' ? mode : ''
    }, {
      onDiagnostic: (reason) => previewDiagnostic(kind, reason)
    })
    if (!preview) return generic
    if (!previewIsFresh(preview)) {
      previewDiagnostic(kind, 'stale-preview')
      return generic
    }
    const formatted = kind === 'message'
      ? formatMessagePreview(preview, locale)
      : formatCallPreview(preview, { mode, locale })
    if (!formatted.applied) {
      previewDiagnostic(kind, 'incomplete-preview')
      return generic
    }
    return { title: formatted.title, body: formatted.body }
  } catch {
    previewDiagnostic(kind, 'preview-failed')
    return generic
  }
}

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'MARK_AS_READ') return

  event.waitUntil((async () => {
    const token = await readSessionToken()
    if (!token) return

    await fetch('/api/v1/users/me/read-state', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        room_id: event.data.roomId,
        last_read_message_id: event.data.lastReadMessageId
      })
    })
  })())
})

self.addEventListener('push', (event) => {
  let payload = {}
  try {
    payload = event.data?.json?.() ?? {}
  } catch {
    payload = { body: event.data?.text?.() ?? '' }
  }

  const isCall = payload.type === 'call'
  const roomId = payload.room_id ?? payload.roomId ?? null
  // Web can mark a message notification read; inline reply is native-only.
  const actions = isCall
    ? [{ action: 'answer', title: 'Answer' }, { action: 'decline', title: 'Decline' }]
    : roomId
      ? [{ action: 'mark-read', title: 'Mark as read' }]
      : []
  event.waitUntil((async () => {
    const previewCopy = await notificationPreviewCopy(payload)
    const title = previewCopy?.title ?? payload.title ?? 'Atoll Chat'
    const options = {
      body: previewCopy?.body ?? payload.body ?? '',
      icon: payload.icon ?? '/android-chrome-192x192.png',
      badge: payload.badge ?? '/notification-badge.png',
      tag: payload.tag ?? payload.notification_id ?? undefined,
      renotify: Boolean(payload.tag),
      data: {
        url: payload.url ?? (roomId ? `/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}` : '/app/'),
        roomId,
        callId: payload.call_id ?? null,
        type: payload.type ?? 'message'
      },
      ...(isCall ? { requireInteraction: true } : {}),
      ...(actions.length > 0 ? { actions } : {})
    }
    await self.registration.showNotification(title, options)
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  if (event.action === 'decline') return

  // Mark as read: hand the room to any open window instead of navigating.
  if (event.action === 'mark-read') {
    const roomId = event.notification.data?.roomId
    event.waitUntil((async () => {
      if (!roomId) return
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of windows) client.postMessage({ type: 'MARK_ROOM_READ', roomId })
    })())
    return
  }

  const url = event.notification.data?.url ?? '/app/'
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (!('focus' in client)) continue
      try { await client.navigate?.(url) } catch {}
      return client.focus()
    }
    return self.clients.openWindow(url)
  })())
})
