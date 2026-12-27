import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decryptNotificationPreview,
  encryptNotificationPreview,
  generateNotificationPreviewKeyPair
} from '../src/lib/notifications/preview.js'

test('notification-preview v2 round-trips a message payload for its own subscription and AAD', async () => {
  const { keyPair, publicKey } = await generateNotificationPreviewKeyPair()
  const context = {
    kind: 'message',
    subscriptionId: 'sub-1',
    targetId: 'preview-1',
    roomId: 'room-1',
    mode: ''
  }
  const envelope = await encryptNotificationPreview(publicKey, {
    v: 2,
    kind: 'message',
    previewId: 'preview-1',
    senderName: 'Alice',
    previewKind: 'text',
    text: 'Hello'
  }, context)
  const parsed = JSON.parse(envelope)
  assert.equal(parsed.v, 2)
  assert.equal(parsed.kind, 'message')
  const opened = await decryptNotificationPreview(envelope, keyPair.privateKey, context)
  assert.equal(opened.senderName, 'Alice')
  assert.equal(opened.text, 'Hello')

  await assert.rejects(() => decryptNotificationPreview(envelope, keyPair.privateKey, {
    ...context,
    subscriptionId: 'sub-2'
  }))
  await assert.rejects(() => decryptNotificationPreview(envelope, keyPair.privateKey, {
    ...context,
    targetId: 'preview-2'
  }))
  await assert.rejects(() => decryptNotificationPreview(envelope, keyPair.privateKey, {
    ...context,
    kind: 'call'
  }))
})

test('call and message previews use distinct kinds in the envelope and AAD', async () => {
  const { keyPair, publicKey } = await generateNotificationPreviewKeyPair()
  const message = await encryptNotificationPreview(publicKey, { v: 2, kind: 'message' }, {
    kind: 'message',
    subscriptionId: 'sub-1',
    targetId: 'target-1',
    roomId: 'room-1',
    mode: ''
  })
  assert.equal(JSON.parse(message).kind, 'message')
  await assert.rejects(() => decryptNotificationPreview(message, keyPair.privateKey, {
    kind: 'call',
    subscriptionId: 'sub-1',
    targetId: 'target-1',
    roomId: 'room-1',
    mode: ''
  }))
})
