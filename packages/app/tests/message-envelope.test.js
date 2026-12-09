import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ENVELOPE_PREFIX, decodeMessage, encodeMessage, isEnvelope } from '../src/lib/chat/message-envelope.js'

test('plain text stays untouched', () => {
  assert.equal(encodeMessage('hello'), 'hello')
  assert.deepEqual(decodeMessage('hello'), { text: 'hello', attachments: [], wrapped: false })
  assert.equal(isEnvelope('hello'), false)
})

test('attachments are wrapped and unwrapped with their manifest fields', () => {
  const wire = encodeMessage('caption', [{
    id: 'a1',
    serverAttachmentId: 'a1',
    name: 'x.webp',
    mimeType: 'image/webp',
    size: 10,
    paddedSize: 65536,
    inputKey: 'key',
    encrypted: true,
    secret: 'drop-me'
  }])

  assert.equal(isEnvelope(wire), true)
  const decoded = decodeMessage(wire)
  assert.equal(decoded.text, 'caption')
  assert.equal(decoded.wrapped, true)
  assert.deepEqual(decoded.attachments, [{
    id: 'a1',
    serverAttachmentId: 'a1',
    name: 'x.webp',
    mimeType: 'image/webp',
    size: 10,
    paddedSize: 65536,
    inputKey: 'key',
    encrypted: true
  }])
})

test('malformed envelopes degrade to the raw text', () => {
  const raw = `${ENVELOPE_PREFIX}{not json`
  const decoded = decodeMessage(raw)
  assert.equal(decoded.wrapped, false)
  assert.equal(decoded.text, raw)
  assert.deepEqual(decoded.attachments, [])
})
