import { definePlugin } from 'coralite'

/** Level 3, position 26 - P2P signalling and data-channel transfer. */
export default definePlugin({
  name: 'p2p',
  server: { context: (_pluginContext) => (_instanceContext) => ({ supported: () => false }) },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const decodeBase64Url = (value) => {
        let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) base64 += '='
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      }

      const aborted = () => {
        const err = new Error('The operation was aborted')
        err.name = 'AbortError'
        return err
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

      /** Seals and relays one signaling message. */
      const relaySignal = async (instanceContext, roomId, signal, target = {}) => {
        const { targetUserId, targetClientId } = target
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
      }

      /** Verifies and decrypts one incoming p2p.signal event. */
      const openEvent = async (instanceContext, event) => {
        const { openP2pSignal } = await import('../lib/crypto/p2p-signaling.js')
        const { rmk } = await signalerFor(instanceContext, event.room_id)
        const token = instanceContext?.auth?.getToken?.()
        const ktRes = await fetch(`/api/v1/kt/user/${encodeURIComponent(event.sender_user_id)}`, {
          headers: token ? { authorization: `Bearer ${token}` } : {}
        })
        if (!ktRes.ok) return null
        const kt = await ktRes.json()
        return openP2pSignal({
          rmk,
          wire: event.envelope,
          roomId: event.room_id,
          senderUserId: event.sender_user_id,
          senderClientId: event.sender_client_id,
          targetClientId: event.target_client_id ?? null,
          publicKey: decodeBase64Url(kt.identity_pubkey)
        })
      }

      const turnServers = async (instanceContext) => {
        try {
          const turn = await instanceContext?.turn?.credentials?.()
          return turn ? [{ urls: turn.urls, username: turn.username, credential: turn.credential }] : []
        } catch {
          return []
        }
      }

      /** FIFO of decrypted signaling messages for one transfer. */
      const createSignalQueue = () => {
        const messages = []
        const waiters = []
        let closed = false
        return {
          push(message) {
            if (closed) return
            const waiter = waiters.shift()
            if (waiter) waiter.resolve(message)
            else messages.push(message)
          },
          next({ signal } = {}) {
            if (closed) return Promise.reject(new Error('P2P transfer closed'))
            const message = messages.shift()
            if (message) return Promise.resolve(message)
            if (signal?.aborted) return Promise.reject(aborted())
            return new Promise((resolve, reject) => {
              const waiter = { resolve, reject }
              waiters.push(waiter)
              signal?.addEventListener('abort', () => {
                const index = waiters.indexOf(waiter)
                if (index >= 0) waiters.splice(index, 1)
                reject(aborted())
              }, { once: true })
            })
          },
          close() {
            closed = true
            messages.length = 0
            for (const waiter of waiters.splice(0)) waiter.reject(new Error('P2P transfer closed'))
          }
        }
      }

      const activeTransfers = new Map()
      const incomingOffers = new Map()
      const offerListeners = new Set()
      const OFFER_TTL_MS = 5 * 60 * 1000
      let offerListenerStarted = false

      /** Buffered offers, dropping stale ones. */
      const liveOffers = () => {
        const now = Date.now()
        for (const [id, offer] of incomingOffers) {
          if (now - offer.receivedAt > OFFER_TTL_MS) incomingOffers.delete(id)
        }
        return [...incomingOffers.values()]
      }

      const notifyOffers = () => {
        const list = liveOffers()
        for (const callback of offerListeners) callback(list)
      }

      /**
       * Keeps incoming offers buffered so a recipient can accept them later
       * (signals are ephemeral and would otherwise be lost).
       */
      const startOfferListener = (instanceContext) => {
        if (offerListenerStarted) return
        offerListenerStarted = true
        instanceContext.socket?.on?.(SOCKET_EVENTS.p2pSignal, async (event) => {
          try {
            const message = await openEvent(instanceContext, event)
            if (!message || message.type !== 'offer') return
            incomingOffers.set(message.transfer_id, {
              transferId: message.transfer_id,
              roomId: event.room_id,
              fromUserId: event.sender_user_id,
              fromClientId: event.sender_client_id,
              message,
              receivedAt: Date.now()
            })
            notifyOffers()
          } catch {}
        })
      }

      const runReceive = async (instanceContext, roomId, options = {}) => {
        const { initialOffer = null, signal, onProgress, establishChannel } = options
        const { receiveFile } = await import('../lib/p2p/session.js')
        const controller = new AbortController()
        const abortExternal = () => controller.abort()
        signal?.addEventListener('abort', abortExternal, { once: true })
        if (signal?.aborted) controller.abort()
        const key = `receive-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        activeTransfers.set(key, controller)

        const queue = createSignalQueue()
        let peer = initialOffer
          ? { userId: initialOffer.fromUserId, clientId: initialOffer.fromClientId }
          : null
        if (initialOffer?.message) queue.push(initialOffer.message)

        const unsub = instanceContext.socket?.on?.(SOCKET_EVENTS.p2pSignal, async (event) => {
          try {
            const message = await openEvent(instanceContext, event)
            if (!message) return
            if (initialOffer && message.transfer_id !== initialOffer.transferId) return
            peer = { userId: event.sender_user_id, clientId: event.sender_client_id }
            queue.push(message)
          } catch {}
        })

        try {
          return await receiveFile({
            iceServers: await turnServers(instanceContext),
            signal: controller.signal,
            onProgress,
            establishChannel,
            signalBus: {
              send: (message) => relaySignal(instanceContext, roomId, message, {
                targetUserId: peer?.userId,
                targetClientId: peer?.clientId
              }),
              next: (opts) => queue.next(opts)
            }
          })
        } finally {
          activeTransfers.delete(key)
          unsub?.()
          signal?.removeEventListener('abort', abortExternal)
          queue.close()
        }
      }

      const runSend = async (instanceContext, roomId, options = {}) => {
        const {
          file,
          recipientUserId,
          recipientClientId,
          transferId,
          signal,
          onProgress,
          establishChannel
        } = options
        if (!file || !recipientUserId || !recipientClientId) {
          throw new Error('P2P send requires a file and a target user and client')
        }
        const { newTransferId, sendFile } = await import('../lib/p2p/session.js')
        const id = transferId ?? newTransferId()
        const controller = new AbortController()
        const abortExternal = () => controller.abort()
        signal?.addEventListener('abort', abortExternal, { once: true })
        if (signal?.aborted) controller.abort()
        activeTransfers.set(id, controller)

        const queue = createSignalQueue()
        const unsub = instanceContext.socket?.on?.(SOCKET_EVENTS.p2pSignal, async (event) => {
          try {
            const message = await openEvent(instanceContext, event)
            if (message?.transfer_id === id) queue.push(message)
          } catch {}
        })

        try {
          return await sendFile({
            file,
            transferId: id,
            iceServers: await turnServers(instanceContext),
            signal: controller.signal,
            onProgress,
            establishChannel,
            signalBus: {
              send: (message) => relaySignal(instanceContext, roomId, message, {
                targetUserId: recipientUserId,
                targetClientId: recipientClientId
              }),
              next: (opts) => queue.next(opts)
            }
          })
        } finally {
          activeTransfers.delete(id)
          unsub?.()
          signal?.removeEventListener('abort', abortExternal)
          queue.close()
        }
      }

      return (instanceContext) => ({
        supported: () => typeof RTCPeerConnection !== 'undefined',

        /** Seals and relays one P2P signaling message. */
        signal: (roomId, signal, options = {}) => relaySignal(instanceContext, roomId, signal, options),

        /** Verifies and decrypts incoming p2p.signal events. */
        onSignal: (callback, signal) => {
          const socket = instanceContext.socket
          return socket?.on?.(SOCKET_EVENTS.p2pSignal, async (event) => {
            try {
              const decrypted = await openEvent(instanceContext, event)
              if (!decrypted) return
              callback({
                ...event,
                signal: decrypted,
                sender_user_id: event.sender_user_id,
                target_user_id: instanceContext?.auth?.session?.()?.user_id ?? null,
                target_client_id: await getClientId(instanceContext)
              })
            } catch {}
          }, signal)
        },

        /**
         * Sends a file to one member over a P2P data channel.
         *
         * @param {string} roomId
         * @param {{ file: File, recipientUserId: string, recipientClientId: string, transferId?: string, signal?: AbortSignal, onProgress?: Function }} options
         */
        send: (roomId, options = {}) => runSend(instanceContext, roomId, options),

        /**
         * Sends one file to several members, settling per recipient.
         *
         * @returns {Promise<Array<{ recipientUserId: string, status: 'complete'|'failed'|'cancelled' }>>}
         */
        sendToMembers: async (roomId, options = {}) => {
          const { members = [], signal, onProgress, transferId } = options
          const { newTransferId } = await import('../lib/p2p/session.js')
          const sharedId = transferId ?? newTransferId()
          const results = []
          for (const member of members) {
            if (signal?.aborted) break
            const memberId = typeof member === 'string' ? member : (member.userId ?? member.user_id)
            const clientId = (typeof member === 'object' && (member.clientId ?? member.client_id)) || 'default'
            if (!memberId) continue
            try {
              const result = await runSend(instanceContext, roomId, {
                ...options,
                recipientUserId: memberId,
                recipientClientId: clientId,
                transferId: `${sharedId}-${memberId}`,
                onProgress: (event) => onProgress?.({ ...event, recipientUserId: memberId })
              })
              results.push({ recipientUserId: memberId, status: 'complete', ...result })
            } catch (err) {
              const status = err?.name === 'AbortError' ? 'cancelled' : 'failed'
              results.push({ recipientUserId: memberId, status, error: err?.message ?? String(err) })
              if (status === 'cancelled') break
            }
          }
          return results
        },

        /** Waits for an incoming offer, receives the file and returns it. */
        receive: (roomId, options = {}) => runReceive(instanceContext, roomId, options),

        /** Buffered incoming offers waiting for accept/decline. */
        offers: () => {
          startOfferListener(instanceContext)
          return liveOffers()
        },

        onOffersChange(callback, signal) {
          startOfferListener(instanceContext)
          offerListeners.add(callback)
          const unsub = () => offerListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          callback(liveOffers())
          return unsub
        },

        /** Accepts a buffered offer and receives the file. */
        async accept(transferId, options = {}) {
          const offer = incomingOffers.get(transferId)
          if (!offer) return null
          incomingOffers.delete(transferId)
          notifyOffers()
          return runReceive(instanceContext, offer.roomId, { ...options, initialOffer: offer })
        },

        /** Declines a buffered offer and tells the sender. */
        async decline(transferId) {
          const offer = incomingOffers.get(transferId)
          if (!offer) return false
          incomingOffers.delete(transferId)
          notifyOffers()
          try {
            await relaySignal(instanceContext, offer.roomId, { transfer_id: transferId, type: 'decline' }, {
              targetUserId: offer.fromUserId,
              targetClientId: offer.fromClientId
            })
          } catch {}
          return true
        },

        /** Aborts an in-flight send started with this transfer id. */
        cancel: async (transferId) => {
          activeTransfers.get(transferId)?.abort()
          return activeTransfers.delete(transferId)
        }
      })
    }
  }
})
