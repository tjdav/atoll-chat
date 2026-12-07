import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSessionSignaler } from '../src/lib/crypto/session-signaling.js'

const generateIdentity = async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicBytes: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  }
}

const setup = async () => {
  const rmk = crypto.getRandomValues(new Uint8Array(32))
  const aliceIdentity = await generateIdentity()
  const bobIdentity = await generateIdentity()
  const publicKeys = { 'u-alice': aliceIdentity.publicBytes, 'u-bob': bobIdentity.publicBytes }

  const alice = createSessionSignaler({
    getRmk: async () => rmk,
    getIdentityPrivateKey: async () => aliceIdentity.privateKey,
    getIdentityPublicKey: async (userId) => publicKeys[userId],
    senderUserId: 'u-alice',
    senderClientId: 'c-alice'
  })
  const bob = createSessionSignaler({
    getRmk: async () => rmk,
    getIdentityPrivateKey: async () => bobIdentity.privateKey,
    getIdentityPublicKey: async (userId) => publicKeys[userId],
    senderUserId: 'u-bob',
    senderClientId: 'c-bob'
  })

  return { alice, bob, rmk, publicKeys }
}

test('a sealed session signal opens for the addressed client', async () => {
  const { alice, bob } = await setup()
  const body = await alice.seal({
    roomId: 'r1',
    sessionId: 's1',
    signal: { signal_type: 'offer', payload: { sdp: 'v=0' } },
    targetClientId: 'c-bob'
  })

  assert.equal(body.sender_client_id, 'c-alice')
  assert.equal(body.target_client_id, 'c-bob')
  assert.equal(typeof body.envelope, 'string')

  const opened = await bob.open({
    roomId: 'r1',
    sessionId: 's1',
    senderUserId: 'u-alice',
    senderClientId: 'c-alice',
    targetClientId: 'c-bob',
    envelope: body.envelope
  })
  assert.equal(opened.signal_type, 'offer')
  assert.deepEqual(opened.payload, { sdp: 'v=0' })
  assert.equal(opened.sender_user_id, 'u-alice')
})

test('signals from an unexpected identity are rejected', async () => {
  const { alice, bob, publicKeys } = await setup()
  const body = await alice.seal({
    roomId: 'r1',
    sessionId: 's1',
    signal: { signal_type: 'ice', payload: {} },
    targetClientId: 'c-bob'
  })

  const mallory = await generateIdentity()
  publicKeys['u-alice'] = mallory.publicBytes

  await assert.rejects(() => bob.open({
    roomId: 'r1',
    sessionId: 's1',
    senderUserId: 'u-alice',
    senderClientId: 'c-alice',
    targetClientId: 'c-bob',
    envelope: body.envelope
  }), /signature/)
})

test('a different session id cannot decrypt the signal', async () => {
  const { alice, bob } = await setup()
  const body = await alice.seal({
    roomId: 'r1',
    sessionId: 's1',
    signal: { signal_type: 'offer', payload: {} },
    targetClientId: 'c-bob'
  })

  await assert.rejects(() => bob.open({
    roomId: 'r1',
    sessionId: 's2',
    senderUserId: 'u-alice',
    senderClientId: 'c-alice',
    targetClientId: 'c-bob',
    envelope: body.envelope
  }))
})

test('without the room key sealing fails', async () => {
  const { alice } = await setup()
  const noKey = createSessionSignaler({
    getRmk: async () => null,
    getIdentityPrivateKey: async () => alice,
    getIdentityPublicKey: async () => null,
    senderUserId: 'u-alice',
    senderClientId: 'c-alice'
  })
  await assert.rejects(
    () => noKey.seal({ roomId: 'r1', sessionId: 's1', signal: { signal_type: 'offer', payload: {} } }),
    /Room key unavailable/
  )
})
