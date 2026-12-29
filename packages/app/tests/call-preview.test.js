import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  decryptCallPreview,
  encryptCallPreview,
  generateCallPreviewKeyPair
} from '../src/lib/calls/call-preview.js'

test('call-preview encrypts for a P-256 recipient key and decrypts only with matching AAD', async () => {
  const { keyPair, publicKey } = await generateCallPreviewKeyPair()
  const context = { subscriptionId: 'sub-1', callId: 'call-1', roomId: 'room-1', mode: 'voice' }
  const envelope = await encryptCallPreview(publicKey, {
    v: 1,
    callId: 'call-1',
    mode: 'voice',
    callerName: 'Alice Morgan',
    roomName: 'Design Team',
    expiresAt: '2026-12-27T14:00:45Z'
  }, context)
  assert.equal(typeof envelope, 'string')
  const parsed = JSON.parse(envelope)
  assert.equal(parsed.v, 2)
  assert.equal(parsed.kind, 'call')
  assert.ok(parsed.epk && parsed.iv && parsed.ct)
  assert.ok(parsed.ct.length > 500)
  const opened = await decryptCallPreview(envelope, keyPair.privateKey, context)
  assert.equal(opened.callerName, 'Alice Morgan')
  assert.equal(opened.roomName, 'Design Team')
  assert.equal(opened.callId, 'call-1')
  await assert.rejects(() => decryptCallPreview(envelope, keyPair.privateKey, { ...context, roomId: 'other-room' }))
})

test('call-preview public key is base64url SPKI P-256', async () => {
  const { publicKey } = await generateCallPreviewKeyPair()
  assert.match(publicKey, /^[A-Za-z0-9_-]+$/)
  const bytes = base64UrlToBytes(publicKey)
  assert.ok(bytes.length > 80)
  assert.equal(bytesToBase64Url(bytes), publicKey)
})
