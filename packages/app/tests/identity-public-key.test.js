import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'

// Known answer for exportKey = 64 bytes of 0x01, derived with the same HKDF
// parameters as deriveIdentityKey (salt = 32 zero bytes, info =
// 'identity-ed25519-v1') and Ed25519 public-key derivation.
const KNOWN_ANSWER = '3d9eb9b96adfb6e0367c654c14062c114600a983210e6614e5e24d81b497b34f'

test('identity public key derivation matches the known answer', async () => {
  const auth = (await authPlugin.client.context(testContext({})))(testContext({}))
  const publicKey = auth.identityPublicKey(new Uint8Array(64).fill(1))
  assert.equal(publicKey.length, 32)
  assert.equal(Buffer.from(publicKey).toString('hex'), KNOWN_ANSWER)
})

test('different export keys produce different identity public keys', async () => {
  const auth = (await authPlugin.client.context(testContext({})))(testContext({}))
  const first = auth.identityPublicKey(new Uint8Array(64).fill(1))
  const second = auth.identityPublicKey(new Uint8Array(64).fill(2))
  assert.notEqual(Buffer.from(first).toString('hex'), Buffer.from(second).toString('hex'))
})
