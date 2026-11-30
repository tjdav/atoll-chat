import { definePlugin } from 'coralite'

/** Level 2, position 17 — messaging features facade. */
export default definePlugin({
  name: 'chat',
  server: {
    context: (pluginContext) => (instanceContext) => ({ rooms: () => [] })
  },
  client: {
    context: async (pluginContext) => {
      const { seal } = await import('../lib/x25519-envelope.js')
      const listeners = new Set()

      const post = async (path, body) => {
        const token = globalThis.localStorage?.getItem('atoll_session_token')
        const response = await fetch(path, {
          method: 'POST',
          headers: token
            ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
            : { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
        if (!response.ok) throw new Error(`${path} failed with ${response.status}`)
        return response.json().catch(() => ({}))
      }

      return (instanceContext) => ({
        send: async (roomId, plaintext) => ({ roomId, plaintext, sendState: 'sending' }),

        onMessage(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        },

        readState: (roomId, lastReadMessageId) => post('/api/v1/users/me/read-state', {
          room_id: roomId,
          last_read_message_id: lastReadMessageId
        }),

        react: (messageId, emoji) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }),
        reply: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reply`, { text }),
        editMessage: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}`, { text }),
        setDisappearingTimer: (roomId, seconds) => post(`/api/v1/rooms/${encodeURIComponent(roomId)}/retention`, { seconds }),

        linkPreview: (url, publicKey) => seal({ url }, publicKey, 'link-preview-v1'),
        extensionProxy: (payload, publicKey) => seal(payload, publicKey, 'extension-proxy-v1')
      })
    }
  }
})
