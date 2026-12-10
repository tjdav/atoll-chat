import { decryptChunks, encryptForRecipient, generateTransferKeyPair } from './encryption.js'
import { receiveTransfer, sendTransfer } from './transfer.js'
import { establishDataChannel } from './connection.js'

/**
 * One-to-one P2P file transfer session (client spec §10.3).
 *
 * Signaling is abstracted as a bus:
 *   send(message)             - relay one message to the peer
 *   next({ signal })          - resolve the next message from the peer
 * Messages carry a transfer id plus a type ('offer' | 'answer' | 'candidate').
 * The receiver's answer includes its ephemeral X25519 public key; the sender
 * encrypts each chunk for that key only.
 */

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Random hex transfer id. */
export function newTransferId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const headerFrame = (header) => JSON.stringify({ type: 'header', ...header })

/**
 * Sends a file to one recipient.
 *
 * @param {{ file: Blob, signalBus: { send: Function, next: Function }, transferId?: string,
 *   iceServers?: object[], signal?: AbortSignal, onProgress?: Function,
 *   establishChannel?: Function, PeerConnectionCtor?: Function }} options
 * @returns {Promise<{ transferId: string, size: number, chunks: number }>}
 */
export async function sendFile(options) {
  const {
    file,
    signalBus,
    transferId = newTransferId(),
    iceServers = [],
    signal,
    onProgress,
    establishChannel = establishDataChannel,
    PeerConnectionCtor
  } = options

  const bytes = new Uint8Array(await file.arrayBuffer())
  let recipientPublicKey = null

  const { pc, channel } = await establishChannel({
    iceServers,
    label: `file-${transferId}`,
    polite: false,
    signal,
    PeerConnectionCtor,
    sendSignal: (message) => signalBus.send({
      transfer_id: transferId,
      type: message.type,
      ...(message.sdp ? { sdp: message.sdp } : {}),
      ...(message.candidate ? { candidate: message.candidate } : {}),
      ...(message.type === 'offer'
        ? { file: { name: file.name, size: file.size, mime_type: file.type } }
        : {})
    }),
    waitForSignal: async ({ signal: abortSignal }) => {
      while (true) {
        const message = await signalBus.next({ signal: abortSignal })
        if (!message) throw new Error('P2P signaling ended')
        if (message.transfer_id !== transferId) continue
        if (message.type === 'decline') {
          const err = new Error('The recipient declined the transfer')
          err.name = 'TransferCancelledError'
          throw err
        }
        if (message.type === 'answer') recipientPublicKey = message.public_key
        return message
      }
    }
  })

  try {
    if (!recipientPublicKey) throw new Error('Recipient encryption key is missing')
    const envelope = await encryptForRecipient(bytes, recipientPublicKey)

    channel.send(headerFrame({
      transfer_id: transferId,
      name: file.name ?? 'attachment',
      mime_type: file.type || 'application/octet-stream',
      size: bytes.length,
      ephemeral_public_key: envelope.ephemeralPublicKey,
      total: envelope.total,
      chunk_size: envelope.chunkSize
    }))

    await sendTransfer(channel, envelope.chunks, {
      signal,
      onProgress: ({ percent, sent, total }) =>
        onProgress?.({ stage: 'transferring', percent, sent, total })
    })

    return { transferId, size: bytes.length, chunks: envelope.total }
  } finally {
    try { channel.close() } catch {}
    try { pc.close() } catch {}
  }
}

/**
 * Receives one file from a sender.
 *
 * @param {{ signalBus: { send: Function, next: Function }, iceServers?: object[],
 *   signal?: AbortSignal, onProgress?: Function, establishChannel?: Function,
 *   PeerConnectionCtor?: Function }} options
 * @returns {Promise<{ transferId: string, name: string, mimeType: string, bytes: Uint8Array }>}
 */
export async function receiveFile(options) {
  const {
    signalBus,
    iceServers = [],
    signal,
    onProgress,
    establishChannel = establishDataChannel,
    PeerConnectionCtor
  } = options

  const keyPair = generateTransferKeyPair()
  const first = await signalBus.next({ signal })
  if (!first || first.type !== 'offer') throw new Error('Expected a P2P offer')
  const transferId = first.transfer_id
  let pendingOffer = first

  const { pc, channel } = await establishChannel({
    iceServers,
    label: `file-${transferId}`,
    polite: true,
    signal,
    PeerConnectionCtor,
    sendSignal: (message) => signalBus.send({
      transfer_id: transferId,
      type: message.type,
      ...(message.sdp ? { sdp: message.sdp } : {}),
      ...(message.candidate ? { candidate: message.candidate } : {}),
      ...(message.type === 'answer' ? { public_key: toBase64Url(keyPair.publicKey) } : {})
    }),
    waitForSignal: async ({ signal: abortSignal }) => {
      if (pendingOffer) {
        const message = pendingOffer
        pendingOffer = null
        return message
      }
      while (true) {
        const message = await signalBus.next({ signal: abortSignal })
        if (!message) throw new Error('P2P signaling ended')
        if (message.transfer_id !== transferId || message.type === 'offer') continue
        return message
      }
    }
  })

  try {
    let header = null
    const chunks = await receiveTransfer(channel, {
      signal,
      onFrame: (frame) => {
        if (frame.type !== 'header') return false
        header = frame
        onProgress?.({ stage: 'receiving', percent: 0, total: frame.total })
        return true
      },
      onProgress: ({ received, total, percent }) =>
        onProgress?.({ stage: 'receiving', percent, received, total })
    })

    if (!header) throw new Error('P2P file header is missing')
    const bytes = await decryptChunks({
      ephemeralPublicKey: header.ephemeral_public_key,
      total: header.total,
      size: header.size,
      chunkSize: header.chunk_size,
      chunks
    }, keyPair.privateKey)

    return {
      transferId,
      name: header.name,
      mimeType: header.mime_type,
      bytes
    }
  } finally {
    try { channel.close() } catch {}
    try { pc.close() } catch {}
  }
}
