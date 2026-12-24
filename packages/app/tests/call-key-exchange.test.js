import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCallKeyExchange, isKeyHolder } from '../src/lib/crypto/call-key-exchange.js'

const setup = () => {
  const callId = 'call-1'
  const alice = createCallKeyExchange({ userId: 'u-alice', callId })
  const bob = createCallKeyExchange({ userId: 'u-bob', callId })
  alice.addPeerEphemeralKey('u-bob', bob.ephemeralPublicKey)
  bob.addPeerEphemeralKey('u-alice', alice.ephemeralPublicKey)
  return { alice, bob }
}

test('the lowest user id is the call key holder', () => {
  assert.equal(isKeyHolder(['u-bob', 'u-alice']), 'u-alice')
  assert.equal(isKeyHolder(['u-zoe']), 'u-zoe')
  assert.equal(isKeyHolder([]), null)
})

test('a wrapped call key reaches the peer and unlocks signals', async () => {
  const { alice, bob } = setup()

  const callKey = alice.generateCallKey()
  const wrapped = await alice.wrapFor('u-bob')
  assert.deepEqual(await bob.unwrap(wrapped), callKey)

  const signal = { signal_type: 'offer', payload: { sdp: 'v=0' } }
  const wire = await alice.seal(signal, 'u-bob')
  assert.deepEqual(await bob.open(wire, 'u-alice'), signal)
})

test('signals are bound to sender and target', async () => {
  const { alice, bob } = setup()
  alice.generateCallKey()
  await bob.unwrap(await alice.wrapFor('u-bob'))

  const wire = await alice.seal({ signal_type: 'ice', payload: {} }, 'u-bob')
  await assert.rejects(() => bob.open(wire, 'u-carol'))
  await assert.rejects(() => alice.open(wire, 'u-bob'))
})

test('rotation drops the key until the new one is distributed', async () => {
  const { alice, bob } = setup()
  alice.generateCallKey()
  await bob.unwrap(await alice.wrapFor('u-bob'))

  alice.rotate()
  bob.rotate()
  assert.equal(alice.callKey(), null)
  await assert.rejects(async () => alice.seal({ signal_type: 'ice', payload: {} }, 'u-bob'))

  const next = alice.generateCallKey()
  await bob.unwrap(await alice.wrapFor('u-bob'))
  assert.deepEqual(bob.callKey(), next)
})

test('rotation keeps previous keys to decrypt in-flight signals', async () => {
  const { alice, bob } = setup()
  alice.generateCallKey()
  await bob.unwrap(await alice.wrapFor('u-bob'))
  const signal = { signal_type: 'offer', payload: { sdp: 'old' } }
  const oldWire = await alice.seal(signal, 'u-bob')

  const next = alice.generateCallKey()
  await bob.unwrap(await alice.wrapFor('u-bob'))
  assert.deepEqual(bob.callKey(), next)
  assert.deepEqual(await bob.open(oldWire, 'u-alice'), signal)
})

test('a peer without an ephemeral key cannot be addressed', async () => {
  const { alice } = setup()
  alice.generateCallKey()
  assert.throws(() => alice.wrapFor('u-carol'), /ephemeral key/)
})
