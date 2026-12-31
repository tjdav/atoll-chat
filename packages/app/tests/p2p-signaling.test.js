import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ed25519 } from '@noble/curves/ed25519.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { encryptJson } from '../src/lib/crypto/rmk.js'
import { openP2pSignal, sealP2pSignal } from '../src/lib/crypto/p2p-signaling.js'
import { decryptChunks, encryptForRecipient } from '../src/lib/p2p/encryption.js'
import p2pPlugin from '../src/plugins/p2p-plugin.js'

const encoder = new TextEncoder()
const encode = (bytes) => Buffer.from(bytes).toString('base64url')
const decode = (value) => new Uint8Array(Buffer.from(value, 'base64url'))

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('p2p signals are room-bound, signed and encrypted', async () => {
  const seed = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = ed25519.getPublicKey(seed)
  const rmk = crypto.getRandomValues(new Uint8Array(32))
  const signal = { signal_type: 'offer', payload: { transfer_id: 't1', sdp: 'v=0' } }
  const context = {
    rmk,
    roomId: 'r1',
    senderUserId: 'u1',
    senderClientId: 'c1',
    targetClientId: 'c2',
    privateKey: seed
  }

  const wire = await sealP2pSignal({ ...context, signal })
  assert.deepEqual(await openP2pSignal({ ...context, wire, publicKey }), signal)

  await assert.rejects(openP2pSignal({ ...context, wire, roomId: 'r2', publicKey }))
  await assert.rejects(openP2pSignal({
    ...context,
    wire,
    publicKey: ed25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))
  }))

  const tampered = Buffer.from(wire, 'base64url')
  tampered[tampered.length - 1] ^= 0xff
  await assert.rejects(openP2pSignal({ ...context, wire: tampered.toString('base64url'), publicKey }))
})

const setupPlugin = async () => {
  const exportKey = crypto.getRandomValues(new Uint8Array(64))
  const roomSecretsKey = hkdf(sha256, exportKey, new Uint8Array(32), encoder.encode('room-secrets-v1'), 32)
  const rmk = crypto.getRandomValues(new Uint8Array(32))
  const sealed = await encryptJson(roomSecretsKey, encode(rmk))
  const rmkEncrypted = encoder.encode(JSON.stringify(sealed))

  const ownerSeed = crypto.getRandomValues(new Uint8Array(32))
  const ownerPublicKey = ed25519.getPublicKey(ownerSeed)
  const peerSeed = crypto.getRandomValues(new Uint8Array(32))
  const peerPublicKey = ed25519.getPublicKey(peerSeed)

  const requests = []
  const handlers = {}
  const ktKeys = { u1: encode(ownerPublicKey), u2: encode(peerPublicKey) }
  const originalFetch = globalThis.fetch

  globalThis.fetch = async (url, init = {}) => {
    const target = String(url)
    requests.push({ url: target, init })
    if (target.includes('/users/me/devices')) return jsonResponse({ devices: [{ client_id: 'c1' }] })
    if (target.includes('/p2p/signal')) return jsonResponse({ delivered_to: 1 })
    if (target.includes('/kt/user/')) return jsonResponse({ identity_pubkey: ktKeys[target.split('/').pop()] })
    return jsonResponse({}, 404)
  }

  const instanceContext = {
    auth: {
      session: () => ({ user_id: 'u1' }),
      getToken: () => 'token-1',
      deriveIdentityKey: async () => ownerSeed,
      roomSecretsKey: (bytes) => hkdf(sha256, bytes, new Uint8Array(32), encoder.encode('room-secrets-v1'), 32)
    },
    secureStorage: {
      get: async (name) => (name === 'derived:identity_private_key' ? encode(exportKey) : null)
    },
    storage: {
      openSqlite: async () => ({ repos: { roomSecrets: { get: async () => ({ rmk_encrypted: rmkEncrypted }) } } })
    },
    socket: {
      on: (channel, handler) => {
        handlers[channel] = handler
        return () => {}
      }
    }
  }

  return {
    rmk,
    ownerPublicKey,
    peerSeed,
    requests,
    handlers,
    instanceContext,
    restore: () => { globalThis.fetch = originalFetch }
  }
}

test('p2p plugin seals outgoing signals and opens incoming ones', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const signal = { signal_type: 'offer', payload: { transfer_id: 't1', sdp: 'v=0' } }

    await assert.rejects(p2p.signal('r1', signal), /target user and client/)

    await p2p.signal('r1', signal, { targetUserId: 'u2', targetClientId: 'c2' })
    const posted = context.requests.find((request) => request.url.includes('/p2p/signal'))
    const body = JSON.parse(posted.init.body)
    assert.equal(body.sender_client_id, 'c1')
    assert.equal(body.target_user_id, 'u2')
    assert.equal(body.target_client_id, 'c2')
    assert.deepEqual(await openP2pSignal({
      rmk: context.rmk,
      wire: body.envelope,
      roomId: 'r1',
      senderUserId: 'u1',
      senderClientId: 'c1',
      targetClientId: 'c2',
      publicKey: context.ownerPublicKey
    }), signal)

    const received = []
    p2p.onSignal((event) => received.push(event))
    const incoming = await sealP2pSignal({
      rmk: context.rmk,
      signal,
      roomId: 'r1',
      senderUserId: 'u2',
      senderClientId: 'c2',
      targetClientId: 'c1',
      privateKey: context.peerSeed
    })
    await context.handlers['p2p.signal']({
      room_id: 'r1',
      sender_user_id: 'u2',
      sender_client_id: 'c2',
      target_client_id: 'c1',
      envelope: incoming
    })

    assert.equal(received.length, 1)
    assert.deepEqual(received[0].signal, signal)
    assert.equal(received[0].sender_user_id, 'u2')
    assert.equal(received[0].target_user_id, 'u1')
  } finally {
    context.restore()
  }
})

test('p2p plugin send uses the sealed signal bus', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const recipientPrivateKey = crypto.getRandomValues(new Uint8Array(32))
    const recipientPublicKey = x25519.getPublicKey(recipientPrivateKey)
    const bytes = crypto.getRandomValues(new Uint8Array(12_000))
    const channel = {
      sent: [],
      onmessage: null,
      closed: false,
      send(data) {
        this.sent.push(data)
        const frame = JSON.parse(data)
        if (frame.type === 'chunk') {
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'ack', index: frame.index }) }))
        }
      },
      close() { this.closed = true }
    }
    const pc = { close() {} }

    const result = await p2p.send('r1', {
      file: new File([bytes], 'note.bin', { type: 'application/octet-stream' }),
      recipientUserId: 'u2',
      recipientClientId: 'c2',
      transferId: 't1',
      establishChannel: async ({ sendSignal, waitForSignal }) => {
        sendSignal({ type: 'offer', sdp: 'offer' })
        const answer = await sealP2pSignal({
          rmk: context.rmk,
          signal: {
            transfer_id: 't1',
            type: 'answer',
            sdp: 'answer',
            public_key: encode(recipientPublicKey)
          },
          roomId: 'r1',
          senderUserId: 'u2',
          senderClientId: 'c2',
          targetClientId: 'c1',
          privateKey: context.peerSeed
        })
        await context.handlers['p2p.signal']({
          room_id: 'r1',
          sender_user_id: 'u2',
          sender_client_id: 'c2',
          target_client_id: 'c1',
          envelope: answer
        })
        await waitForSignal({})
        return { pc, channel }
      }
    })

    assert.equal(result.transferId, 't1')
    const header = JSON.parse(channel.sent[0])
    assert.equal(header.type, 'header')
    assert.equal(header.name, 'note.bin')
    const chunks = channel.sent.slice(1).map(JSON.parse).filter((frame) => frame.type === 'chunk')
    assert.deepEqual(await decryptChunks({
      ephemeralPublicKey: header.ephemeral_public_key,
      total: header.total,
      size: header.size,
      chunkSize: header.chunk_size,
      chunks
    }, recipientPrivateKey), bytes)
  } finally {
    context.restore()
  }
})

test('p2p plugin cancel aborts the in-flight send', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const sending = p2p.send('r1', {
      file: new File([new Uint8Array(4)], 'x.bin', { type: 'application/octet-stream' }),
      recipientUserId: 'u2',
      recipientClientId: 'c2',
      transferId: 't2',
      establishChannel: ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await p2p.cancel('t2')
    await assert.rejects(sending, { name: 'AbortError' })
  } finally {
    context.restore()
  }
})

test('p2p plugin receive answers an offer and returns the decrypted file', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const bytes = crypto.getRandomValues(new Uint8Array(9_000))
    const channel = { onmessage: null, onclose: null, send() {}, close() {} }
    const pc = { close() {} }

    const receiving = p2p.receive('r1', {
      establishChannel: async ({ sendSignal, waitForSignal }) => {
        await waitForSignal({})
        sendSignal({ type: 'answer', sdp: 'answer' })
        return { pc, channel }
      }
    })

    // The transfer starts when the sealed offer reaches the socket handler.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const offer = await sealP2pSignal({
      rmk: context.rmk,
      signal: { transfer_id: 't9', type: 'offer', sdp: 'offer' },
      roomId: 'r1',
      senderUserId: 'u2',
      senderClientId: 'c2',
      targetClientId: 'c1',
      privateKey: context.peerSeed
    })
    await context.handlers['p2p.signal']({
      room_id: 'r1',
      sender_user_id: 'u2',
      sender_client_id: 'c2',
      target_client_id: 'c1',
      envelope: offer
    })

    // Wait for the answer to be relayed, then read the recipient key from it.
    let answer = null
    for (let attempt = 0; attempt < 100 && !answer; attempt += 1) {
      const posted = context.requests.filter((request) => request.url.includes('/p2p/signal')).at(-1)
      if (posted) {
        const body = JSON.parse(posted.init.body)
        answer = await openP2pSignal({
          rmk: context.rmk,
          wire: body.envelope,
          roomId: 'r1',
          senderUserId: 'u1',
          senderClientId: 'c1',
          targetClientId: 'c2',
          publicKey: context.ownerPublicKey
        })
      } else {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    assert.ok(answer?.public_key)

    while (!channel.onmessage) await new Promise((resolve) => setTimeout(resolve, 5))
    const envelope = await encryptForRecipient(bytes, decode(answer.public_key))
    channel.onmessage({ data: JSON.stringify({
      type: 'header',
      transfer_id: 't9',
      name: 'incoming.bin',
      mime_type: 'application/octet-stream',
      size: bytes.length,
      ephemeral_public_key: envelope.ephemeralPublicKey,
      total: envelope.total,
      chunk_size: envelope.chunkSize
    }) })
    for (const chunk of envelope.chunks) {
      channel.onmessage({ data: JSON.stringify({ type: 'chunk', index: chunk.index, total: envelope.total, nonce: chunk.nonce, data: chunk.data }) })
    }
    channel.onmessage({ data: JSON.stringify({ type: 'complete', total: envelope.total }) })

    const result = await receiving
    assert.equal(result.transferId, 't9')
    assert.equal(result.name, 'incoming.bin')
    assert.deepEqual(result.bytes, bytes)
  } finally {
    context.restore()
  }
})

const bufferOffer = async (context, p2p, transferId) => {
  const envelope = await sealP2pSignal({
    rmk: context.rmk,
    signal: { transfer_id: transferId, type: 'offer', sdp: 'offer' },
    roomId: 'r1',
    senderUserId: 'u2',
    senderClientId: 'c2',
    targetClientId: 'c1',
    privateKey: context.peerSeed
  })
  await context.handlers['p2p.signal']({
    room_id: 'r1',
    sender_user_id: 'u2',
    sender_client_id: 'c2',
    target_client_id: 'c1',
    envelope
  })
}

test('p2p plugin buffers offers and accept feeds them into the receive session', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const counts = []
    p2p.onOffersChange((offers) => counts.push(offers.length))
    await bufferOffer(context, p2p, 't5')

    assert.deepEqual(p2p.offers().map((offer) => offer.transferId), ['t5'])
    assert.deepEqual(counts, [0, 1])
    assert.equal(p2p.offers()[0].fromUserId, 'u2')

    let seenOffer = null
    await assert.rejects(p2p.accept('t5', {
      establishChannel: async ({ waitForSignal }) => {
        seenOffer = await waitForSignal({})
        throw Object.assign(new Error('stop'), { name: 'AbortError' })
      }
    }), { name: 'AbortError' })

    assert.equal(seenOffer.type, 'offer')
    assert.equal(seenOffer.sdp, 'offer')
    assert.equal(p2p.offers().length, 0)
  } finally {
    context.restore()
  }
})

test('p2p plugin decline notifies the sender and clears the offer', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    p2p.offers() // starts the offer listener
    await bufferOffer(context, p2p, 't6')

    assert.equal(await p2p.decline('t6'), true)
    assert.equal(p2p.offers().length, 0)

    const posted = context.requests.filter((request) => request.url.includes('/p2p/signal')).at(-1)
    const body = JSON.parse(posted.init.body)
    assert.equal(body.target_user_id, 'u2')
    assert.equal(body.target_client_id, 'c2')
    const signal = await openP2pSignal({
      rmk: context.rmk,
      wire: body.envelope,
      roomId: 'r1',
      senderUserId: 'u1',
      senderClientId: 'c1',
      targetClientId: 'c2',
      publicKey: context.ownerPublicKey
    })
    assert.deepEqual(signal, { transfer_id: 't6', type: 'decline' })
  } finally {
    context.restore()
  }
})

test('p2p plugin sendToMembers settles each recipient', async () => {
  const context = await setupPlugin()
  try {
    const p2p = (await p2pPlugin.client.context(testContext({})))(testContext(context.instanceContext))
    const recipientPrivateKey = crypto.getRandomValues(new Uint8Array(32))
    const recipientPublicKey = x25519.getPublicKey(recipientPrivateKey)
    const channel = {
      sent: [],
      onmessage: null,
      send(data) {
        this.sent.push(data)
        const frame = JSON.parse(data)
        if (frame.type === 'chunk') {
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'ack', index: frame.index }) }))
        }
      },
      close() {}
    }
    const progress = []
    let calls = 0

    const results = await p2p.sendToMembers('r1', {
      file: new File([new Uint8Array(4000)], 'fan.bin', { type: 'application/octet-stream' }),
      members: ['u2', 'u3'],
      transferId: 'fan',
      onProgress: (event) => progress.push(event.recipientUserId),
      establishChannel: async ({ sendSignal, waitForSignal }) => {
        calls += 1
        if (calls === 2) throw new Error('peer offline')
        sendSignal({ type: 'offer', sdp: 'offer' })
        const answer = await sealP2pSignal({
          rmk: context.rmk,
          signal: { transfer_id: 'fan-u2', type: 'answer', sdp: 'answer', public_key: encode(recipientPublicKey) },
          roomId: 'r1',
          senderUserId: 'u2',
          senderClientId: 'c2',
          targetClientId: 'c1',
          privateKey: context.peerSeed
        })
        await context.handlers['p2p.signal']({
          room_id: 'r1', sender_user_id: 'u2', sender_client_id: 'c2', target_client_id: 'c1', envelope: answer
        })
        await waitForSignal({})
        return { pc: { close() {} }, channel }
      }
    })

    assert.deepEqual(results.map((result) => [result.recipientUserId, result.status]), [
      ['u2', 'complete'],
      ['u3', 'failed']
    ])
    assert.ok(progress.length > 0 && progress.every((id) => id === 'u2'))
    assert.ok(channel.sent.length > 1)
  } finally {
    context.restore()
  }
})
