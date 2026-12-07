import assert from 'node:assert/strict'
import { test } from 'node:test'

import { x25519 } from '@noble/curves/ed25519.js'

import {
  openCallSignal,
  openSessionSignal,
  sealCallSignal,
  sealSessionSignal,
  unwrapCallKey,
  wrapCallKey
} from '../src/lib/crypto/signaling.js'

const toBase64Url = (bytes) => Buffer.from(bytes).toString('base64url')

const generateIdentity = async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyBytes: publicKey }
}

test('a call key wraps to an ephemeral key and only that key unwraps it', async () => {
  const callKey = crypto.getRandomValues(new Uint8Array(32))
  const senderEphemeral = crypto.getRandomValues(new Uint8Array(32))
  const recipientEphemeral = crypto.getRandomValues(new Uint8Array(32))
  const recipientPublic = x25519.getPublicKey(recipientEphemeral)

  const envelope = await wrapCallKey(callKey, recipientPublic, senderEphemeral)
  assert.deepEqual(await unwrapCallKey(envelope, recipientEphemeral), callKey)

  const wrongKey = crypto.getRandomValues(new Uint8Array(32))
  await assert.rejects(() => unwrapCallKey(envelope, wrongKey))
})

test('call signals round-trip with the call key and bound context', async () => {
  const callKey = crypto.getRandomValues(new Uint8Array(32))
  const signal = { signal_type: 'offer', payload: { sdp: 'v=0...' } }
  const context = { callKey, callId: 'call-1', senderUserId: 'u1', targetUserId: 'u2' }

  const wire = await sealCallSignal({ ...context, signal })
  assert.deepEqual(await openCallSignal(wire, context), signal)

  await assert.rejects(() => openCallSignal(wire, { ...context, targetUserId: 'u3' }))
  await assert.rejects(() => openCallSignal(wire, { ...context, callId: 'call-2' }))

  const tampered = Buffer.from(wire, 'base64url')
  tampered[tampered.length - 1] ^= 0xff
  await assert.rejects(() => openCallSignal(tampered.toString('base64url'), context))
})

test('session signals are signed and encrypted', async () => {
  const identity = await generateIdentity()
  const sessionSignalKey = crypto.getRandomValues(new Uint8Array(32))
  const signal = { signal_type: 'offer', payload: { description: 'x' } }
  const context = {
    sessionSignalKey,
    sessionId: 's1',
    senderUserId: 'u1',
    senderClientId: 'c1',
    targetClientId: 'c2',
    identityPublicKey: identity.publicKey
  }

  const wire = await sealSessionSignal({ ...context, signal, identityPrivateKey: identity.privateKey })
  const bytes = Buffer.from(wire, 'base64url')
  assert.ok(bytes.length > 64 + 12 + 16)

  const opened = await openSessionSignal(wire, context)
  assert.deepEqual(opened, {
    session_id: 's1',
    sender_user_id: 'u1',
    sender_client_id: 'c1',
    signal_type: 'offer',
    payload: { description: 'x' }
  })

  await assert.rejects(() => openSessionSignal(wire, { ...context, targetClientId: null }))

  const otherIdentity = await generateIdentity()
  await assert.rejects(
    () => openSessionSignal(wire, { ...context, identityPublicKey: otherIdentity.publicKey }),
    /signature/
  )

  const tampered = Buffer.from(wire, 'base64url')
  tampered[tampered.length - 20] ^= 0xff
  await assert.rejects(() => openSessionSignal(tampered.toString('base64url'), context))
})

test('a truncated session signal is rejected', async () => {
  const identity = await generateIdentity()
  await assert.rejects(
    () => openSessionSignal(toBase64Url(new Uint8Array(10)), {
      sessionSignalKey: new Uint8Array(32),
      sessionId: 's1',
      senderUserId: 'u1',
      senderClientId: 'c1',
      identityPublicKey: identity.publicKey
    }),
    /truncated/
  )
})
