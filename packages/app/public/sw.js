import { readSessionToken } from './secure-storage-swi.js'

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
  const options = {
    body: payload.body ?? '',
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

  event.waitUntil(self.registration.showNotification(payload.title ?? 'Atoll Chat', options))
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
