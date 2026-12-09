import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ed25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { encryptJson } from '../src/lib/crypto/rmk.js'
import { openP2pSignal, sealP2pSignal } from '../src/lib/crypto/p2p-signaling.js'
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
    const p2p = p2pPlugin.client.context({})(context.instanceContext)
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
