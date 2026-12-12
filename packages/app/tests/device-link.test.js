import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createLinkKeys,
  createLinkSecret,
  fromBase64Url,
  linkCode,
  openBundle,
  secretHash,
  sealBundle,
  toBase64Url
} from '../src/lib/device-link/crypto.js'

test('link codes match the server derivation', () => {
  // Pinned identically in server/tests/device_linking.rs.
  assert.equal(linkCode(new Uint8Array(32)), 'CSM7-NBFR')
  assert.match(linkCode(createLinkKeys().publicKey), /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
})

test('a bundle seals to the new device and fails for another key', async () => {
  const newDevice = createLinkKeys()
  const approver = createLinkKeys()
  const bundle = { session_token: 'tok', preferences_key: 'pk' }

  const { approverPublicKey, sealed } = await sealBundle({
    bundle,
    linkId: 'lnk_1',
    newDevicePublicKey: newDevice.publicKey,
    approverPrivateKey: approver.privateKey
  })

  assert.deepEqual(
    await openBundle({
      sealed,
      linkId: 'lnk_1',
      newDevicePrivateKey: newDevice.privateKey,
      approverPublicKey: fromBase64Url(approverPublicKey)
    }),
    bundle
  )

  await assert.rejects(openBundle({
    sealed,
    linkId: 'lnk_1',
    newDevicePrivateKey: createLinkKeys().privateKey,
    approverPublicKey: fromBase64Url(approverPublicKey)
  }))

  // The link id is bound as AAD.
  await assert.rejects(openBundle({
    sealed,
    linkId: 'lnk_2',
    newDevicePrivateKey: newDevice.privateKey,
    approverPublicKey: fromBase64Url(approverPublicKey)
  }))
})

test('the link secret hash is stable and 32 bytes', async () => {
  const secret = createLinkSecret()
  const hash = await secretHash(secret)
  assert.equal(hash, await secretHash(secret))
  assert.equal(fromBase64Url(hash).length, 32)
  assert.ok(toBase64Url(secret).length > 20)
})
