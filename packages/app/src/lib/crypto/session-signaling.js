/**
 * Session signaling over the RMK-derived key (client spec §3.12).
 *
 * The server relays signals opaquely; clients verify the sender's Ed25519
 * signature against their KT-verified identity key before decrypting.
 */
import { deriveSessionSignalKey } from './rmk.js'
import { openSessionSignal, sealSessionSignal } from './signaling.js'

/**
 * @param {{
 *   getRmk: (roomId: string) => Promise<Uint8Array | null>,
 *   getIdentityPrivateKey: () => Promise<CryptoKey>,
 *   getIdentityPublicKey: (userId: string) => Promise<CryptoKey | Uint8Array>,
 *   senderUserId: string,
 *   senderClientId: string
 * }} options
 */
export function createSessionSignaler(options) {
  const {
    getRmk,
    getIdentityPrivateKey,
    getIdentityPublicKey,
    senderUserId,
    senderClientId
  } = options

  const signalKey = async (roomId, sessionId) => {
    const rmk = await getRmk(roomId)
    if (!rmk) throw new Error('Room key unavailable')
    return deriveSessionSignalKey(rmk, sessionId)
  }

  const asVerifyKey = async (value) => {
    if (value && typeof value === 'object' && value.type === 'public') return value
    return crypto.subtle.importKey('raw', value, { name: 'Ed25519' }, false, ['verify'])
  }

  return {
    /**
     * Builds the request body the server expects:
     * `{ sender_client_id, target_client_id?, envelope }`.
     */
    async seal({ roomId, sessionId, signal, targetClientId = null }) {
      const envelope = await sealSessionSignal({
        sessionSignalKey: await signalKey(roomId, sessionId),
        signal,
        sessionId,
        senderUserId,
        senderClientId,
        targetClientId,
        identityPrivateKey: await getIdentityPrivateKey()
      })
      return {
        sender_client_id: senderClientId,
        ...(targetClientId ? { target_client_id: targetClientId } : {}),
        envelope
      }
    },

    /**
     * Verifies and decrypts an incoming `session.signal` event.
     *
     * @param {{ roomId: string, sessionId: string, senderUserId: string, senderClientId: string,
     *   targetClientId?: string | null, envelope: string }} params
     */
    async open({ roomId, sessionId, senderUserId, senderClientId, targetClientId = null, envelope }) {
      const identityPublicKey = await asVerifyKey(await getIdentityPublicKey(senderUserId))
      return openSessionSignal(envelope, {
        sessionSignalKey: await signalKey(roomId, sessionId),
        sessionId,
        senderUserId,
        senderClientId,
        targetClientId,
        identityPublicKey
      })
    }
  }
}
