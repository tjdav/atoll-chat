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
