import { definePlugin } from 'coralite'

/** Level 3, position 26 - P2P signalling and data-channel transfer. */
export default definePlugin({
  name: 'p2p',
  server: { context: (_pluginContext) => (_instanceContext) => ({ supported: () => false }) },
  client: {
    context: (_pluginContext) => {
      const decodeBase64Url = (value) => {
        let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) base64 += '='
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      }

      /** Decrypts the room's RMK from room_secrets, or null. */
      const roomRmk = async (instanceContext, roomId) => {
        const userId = instanceContext?.auth?.session?.()?.user_id
        if (!userId) return null
        try {
          const { decryptJson } = await import('../lib/crypto/rmk.js')
          const sqlite = await instanceContext?.storage?.openSqlite?.(userId)
          const secret = await sqlite?.repos?.roomSecrets?.get?.(roomId)
          if (!secret?.rmk_encrypted) return null
          const rawExportKey = await instanceContext?.secureStorage?.get?.('derived:identity_private_key')
          const exportBytes = typeof rawExportKey === 'string' ? decodeBase64Url(rawExportKey) : rawExportKey
          const key = instanceContext?.auth?.roomSecretsKey?.(exportBytes)
          const sealed = JSON.parse(new TextDecoder().decode(secret.rmk_encrypted))
          const encoded = await decryptJson(key, sealed)
          return typeof encoded === 'string' ? decodeBase64Url(encoded) : new Uint8Array(encoded)
        } catch {
          return null
        }
      }

      const getClientId = async (instanceContext) => {
        const token = instanceContext?.auth?.getToken?.()
        if (!token || typeof globalThis.fetch !== 'function') return 'client-web'
        try {
          const res = await fetch('/api/v1/users/me/devices', {
            headers: { authorization: `Bearer ${token}` }
          })
          const body = res.ok ? await res.json().catch(() => ({})) : {}
          return body.devices?.[0]?.client_id ?? 'client-web'
        } catch {
          return 'client-web'
        }
      }

      const signalerFor = async (instanceContext, roomId) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? null
        if (!userId) throw new Error('Not authenticated')
        const rmk = await roomRmk(instanceContext, roomId)
        if (!rmk) throw new Error('Room key unavailable')
        const rawExportKey = await instanceContext?.secureStorage?.get?.('derived:identity_private_key')
        const exportBytes = typeof rawExportKey === 'string' ? decodeBase64Url(rawExportKey) : rawExportKey
        const privateKey = await instanceContext?.auth?.deriveIdentityKey?.(exportBytes)
        const clientId = await getClientId(instanceContext)
        return { rmk, privateKey, clientId, userId }
      }

      return (instanceContext) => ({
        supported: () => typeof RTCPeerConnection !== 'undefined',

        /**
         * Seals and relays one P2P signaling message.
         *
         * @param {string} roomId
         * @param {{ signal_type: string, payload: object }} signal
         * @param {{ targetUserId: string, targetClientId: string }} options
         */
        signal: async (roomId, signal, options = {}) => {
          const { targetUserId, targetClientId } = options
          if (!targetUserId || !targetClientId) {
            throw new Error('P2P signaling requires a target user and client')
          }
          const { sealP2pSignal } = await import('../lib/crypto/p2p-signaling.js')
          const { rmk, privateKey, clientId, userId } = await signalerFor(instanceContext, roomId)
          const envelope = await sealP2pSignal({
            rmk,
            signal,
            roomId,
            senderUserId: userId,
            senderClientId: clientId,
            targetClientId,
            privateKey
          })
          const token = instanceContext?.auth?.getToken?.()
          const response = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/p2p/signal`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(token ? { authorization: `Bearer ${token}` } : {})
            },
            body: JSON.stringify({
              sender_client_id: clientId,
              target_user_id: targetUserId,
              target_client_id: targetClientId,
              envelope
            })
          })
          if (!response.ok) throw new Error(`P2P signal failed with ${response.status}`)
          return response.json().catch(() => ({}))
        },

        /**
         * Verifies and decrypts incoming `p2p.signal` events. The callback
         * receives the server event plus the decrypted `signal`.
         */
        onSignal: (callback, signal) => {
          const socket = instanceContext.socket
          return socket?.on?.('p2p.signal', async (event) => {
            try {
              const { openP2pSignal } = await import('../lib/crypto/p2p-signaling.js')
              const { rmk, userId, clientId } = await signalerFor(instanceContext, event?.room_id)
              const token = instanceContext?.auth?.getToken?.()
              const ktRes = await fetch(`/api/v1/kt/user/${encodeURIComponent(event.sender_user_id)}`, {
                headers: token ? { authorization: `Bearer ${token}` } : {}
              })
              if (!ktRes.ok) return
              const kt = await ktRes.json()
              const decrypted = await openP2pSignal({
                rmk,
                wire: event.envelope,
                roomId: event.room_id,
                senderUserId: event.sender_user_id,
                senderClientId: event.sender_client_id,
                targetClientId: event.target_client_id ?? null,
                publicKey: decodeBase64Url(kt.identity_pubkey)
              })
              callback({
                ...event,
                signal: decrypted,
                sender_user_id: event.sender_user_id,
                target_user_id: userId,
                target_client_id: clientId
              })
            } catch {}
          }, signal)
        },

        /** Data-channel file send is layered on the lib/p2p primitives. */
        send: async () => null,
        cancel: async () => {}
      })
    }
  }
})
