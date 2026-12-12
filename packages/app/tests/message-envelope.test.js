import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ENVELOPE_PREFIX, decodeMessage, encodeMessage, isEnvelope } from '../src/lib/chat/message-envelope.js'

test('plain text stays untouched', () => {
  assert.equal(encodeMessage('hello'), 'hello')
  assert.deepEqual(decodeMessage('hello'), { text: 'hello', attachments: [], mentions: [], voice: null, linkPreview: null, expiresAt: null, wrapped: false })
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

test('mentions are wrapped without attachments and invalid spans are dropped', () => {
  const wire = encodeMessage('Hey @Alex', [], [
    { user_id: 'u-alex', offset: 4, length: 5 },
    { user_id: 'u-bad', offset: 2, length: 3 }
  ])
  assert.equal(isEnvelope(wire), true)
  assert.deepEqual(decodeMessage(wire), {
    text: 'Hey @Alex',
    attachments: [],
    mentions: [{ user_id: 'u-alex', offset: 4, length: 5 }],
    voice: null,
    linkPreview: null,
    expiresAt: null,
    wrapped: true
  })
})

test('voice metadata is normalized and round-trips', () => {
  const wire = encodeMessage('', [], [], { durationMs: 15200.4, peaks: [0.2, 2, -1, 'x'] })
  const decoded = decodeMessage(wire)
  assert.deepEqual(decoded.voice, { durationMs: 15200, peaks: [0.2, 1, 0] })
  assert.equal(decoded.wrapped, true)

  // Invalid metadata is dropped rather than failing the whole message.
  assert.equal(encodeMessage('hi', [], [], { durationMs: 0 }), 'hi')
  assert.equal(decodeMessage(encodeMessage('hi', [], [], { durationMs: -5 })).voice, null)
})

test('link previews are normalized and round-trip', () => {
  const wire = encodeMessage('read https://example.com/a', [], [], null, {
    url: 'https://example.com/a',
    title: 'Title',
    description: 'Desc',
    image: 'javascript:alert(1)',
    site_name: 'Example',
    fallback: false
  })
  const decoded = decodeMessage(wire)
  assert.deepEqual(decoded.linkPreview, {
    url: 'https://example.com/a',
    title: 'Title',
    description: 'Desc',
    image: '',
    site_name: 'Example',
    fallback: false
  })

  // A non-http URL is rejected entirely.
  assert.equal(encodeMessage('x', [], [], null, { url: 'javascript:alert(1)', title: 't' }), 'x')
})

test('the expiry timestamp round-trips', () => {
  const wire = encodeMessage('bye', [], [], null, null, 1700000000000)
  assert.equal(decodeMessage(wire).expiresAt, 1700000000000)
  assert.equal(encodeMessage('bye', [], [], null, null, 0), 'bye')
  assert.equal(decodeMessage('bye').expiresAt, null)
})

test('malformed envelopes degrade to the raw text', () => {
  const raw = `${ENVELOPE_PREFIX}{not json`
  const decoded = decodeMessage(raw)
  assert.equal(decoded.wrapped, false)
  assert.equal(decoded.text, raw)
  assert.deepEqual(decoded.attachments, [])
  assert.deepEqual(decoded.mentions, [])
  assert.equal(decoded.voice, null)
})
