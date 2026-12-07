import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  decryptJson,
  decryptRoomMetadata,
  deriveRoomMetadataKey,
  deriveSessionMetadataKey,
  deriveSessionSignalKey,
  encryptJson,
  encryptRoomMetadata,
  generateRmk
} from '../src/lib/crypto/rmk.js'

const hex = (bytes) => Buffer.from(bytes).toString('hex')

test('the RMK is 32 random bytes', () => {
  const first = generateRmk()
  const second = generateRmk()
  assert.equal(first.length, 32)
  assert.notEqual(hex(first), hex(second))
})

test('sub-keys are purpose-separated and session-bound', () => {
  const rmk = new Uint8Array(32).fill(3)
  const metadataKey = deriveRoomMetadataKey(rmk)
  const sessionMetadataKey = deriveSessionMetadataKey(rmk)
  const signalA = deriveSessionSignalKey(rmk, 'session-a')
  const signalB = deriveSessionSignalKey(rmk, 'session-b')
  const signalA2 = deriveSessionSignalKey(rmk, 'session-a')

  assert.equal(metadataKey.length, 32)
  assert.notEqual(hex(metadataKey), hex(sessionMetadataKey))
  assert.notEqual(hex(signalA), hex(signalB))
  assert.equal(hex(signalA), hex(signalA2))

  const otherRmk = new Uint8Array(32).fill(4)
  assert.notEqual(hex(deriveRoomMetadataKey(otherRmk)), hex(metadataKey))
})

test('room metadata round-trips and defaults the name', async () => {
  const rmk = generateRmk()
  const blob = await encryptRoomMetadata(rmk, { name: 'Design Team', created_by: 'u1' })

  const metadata = await decryptRoomMetadata(rmk, blob)
  assert.equal(metadata.name, 'Design Team')
  assert.equal(metadata.created_by, 'u1')
  assert.equal(metadata.schema_version, 1)

  const unnamed = await decryptRoomMetadata(rmk, await encryptRoomMetadata(rmk, { name: '' }))
  assert.equal(unnamed.name, 'Untitled room')

  await assert.rejects(() => decryptRoomMetadata(generateRmk(), blob))
})

test('encryptJson only decrypts with the same key', async () => {
  const key = crypto.getRandomValues(new Uint8Array(32))
  const other = crypto.getRandomValues(new Uint8Array(32))
  const blob = await encryptJson(key, { a: 1, nested: ['x'] })

  assert.deepEqual(await decryptJson(key, blob), { a: 1, nested: ['x'] })
  await assert.rejects(() => decryptJson(other, blob))
})
