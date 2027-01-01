import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ENVELOPE_PREFIX, decodeMessage, encodeMessage, isEnvelope } from '../src/lib/chat/message-envelope.js'

test('plain text stays untouched', () => {
  assert.equal(encodeMessage('hello'), 'hello')
  assert.deepEqual(decodeMessage('hello'), { text: 'hello', attachments: [], mentions: [], voice: null, linkPreview: null, expiresAt: null, sticker: null, senderName: null, senderAvatar: undefined, profileUpdate: false, attachmentVariants: null, wrapped: false })
  assert.equal(isEnvelope('hello'), false)
})

test('attachments are wrapped and unwrapped with their manifest fields', () => {
  const wire = encodeMessage('caption', { attachments: [{
    id: 'a1',
    serverAttachmentId: 'a1',
    name: 'x.webp',
    mimeType: 'image/webp',
    size: 10,
    paddedSize: 65536,
    inputKey: 'key',
    encrypted: true,
    thumbnailFileId: 'thumb-1',
    thumbnailMimeType: 'image/jpeg',
    secret: 'drop-me'
  }] })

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
    encrypted: true,
    thumbnailFileId: 'thumb-1',
    thumbnailMimeType: 'image/jpeg'
  }])
})

test('mentions are wrapped without attachments and invalid spans are dropped', () => {
  const wire = encodeMessage('Hey @Alex', { mentions: [
    { user_id: 'u-alex', offset: 4, length: 5 },
    { user_id: 'u-bad', offset: 2, length: 3 }
  ] })
  assert.equal(isEnvelope(wire), true)
  assert.deepEqual(decodeMessage(wire), {
    text: 'Hey @Alex',
    attachments: [],
    mentions: [{ user_id: 'u-alex', offset: 4, length: 5 }],
    voice: null,
    linkPreview: null,
    expiresAt: null,
    sticker: null,
    senderName: null,
    senderAvatar: undefined,
    profileUpdate: false,
    attachmentVariants: null,
    wrapped: true
  })
})

test('voice metadata is normalized and round-trips', () => {
  const wire = encodeMessage('', { voice: { durationMs: 15200.4, peaks: [0.2, 2, -1, 'x'] } })
  const decoded = decodeMessage(wire)
  assert.deepEqual(decoded.voice, { durationMs: 15200, peaks: [0.2, 1, 0] })
  assert.equal(decoded.wrapped, true)

  // Invalid metadata is dropped rather than failing the whole message.
  assert.equal(encodeMessage('hi', { voice: { durationMs: 0 } }), 'hi')
  assert.equal(decodeMessage(encodeMessage('hi', { voice: { durationMs: -5 } })).voice, null)
})

test('link previews are normalized and round-trip', () => {
  const wire = encodeMessage('read https://example.com/a', { linkPreview: {
    url: 'https://example.com/a',
    title: 'Title',
    description: 'Desc',
    image: 'javascript:alert(1)',
    site_name: 'Example',
    fallback: false
  } })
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
  assert.equal(encodeMessage('x', { linkPreview: { url: 'javascript:alert(1)', title: 't' } }), 'x')
})

test('sticker references are normalized and round-trip', () => {
  const wire = encodeMessage('', { sticker: { pack_id: 'atoll-default', sticker_id: 'wave', extra: 'drop' } })
  assert.deepEqual(decodeMessage(wire).sticker, { pack_id: 'atoll-default', sticker_id: 'wave' })
  assert.equal(encodeMessage('', { sticker: { pack_id: '', sticker_id: 'wave' } }), '')
})

test('the expiry timestamp round-trips', () => {
  const wire = encodeMessage('bye', { expiresAt: 1700000000000 })
  assert.equal(decodeMessage(wire).expiresAt, 1700000000000)
  assert.equal(encodeMessage('bye', { expiresAt: 0 }), 'bye')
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

test('the sender display name travels inside the envelope', () => {
  const wire = encodeMessage('hello', { senderName: '  Alice   Morgan ' })
  assert.equal(decodeMessage(wire).senderName, 'Alice Morgan')
  // A name alone is enough to wrap a plain message.
  const named = encodeMessage('just a name', { senderName: 'Bob' })
  assert.equal(isEnvelope(named), true)
  assert.equal(decodeMessage(named).text, 'just a name')
  assert.equal(decodeMessage(named).senderName, 'Bob')
  // Long names are bounded and empty ones are dropped.
  assert.equal(decodeMessage(encodeMessage('x', { senderName: 'n'.repeat(300) })).senderName.length, 100)
  assert.equal(encodeMessage('plain', { senderName: '   ' }), 'plain')
  assert.equal(decodeMessage('plain').senderName, null)
})

test('sender avatar manifests and profile updates travel inside the envelope', () => {
  const meta = {
    id: 'att-avatar-1',
    serverAttachmentId: 'att-avatar-1',
    inputKey: 'avatar-key',
    originalPlaintextSize: 1234,
    mimeType: 'image/avif',
    purpose: 'user-avatar',
    roomId: ''
  }
  const wire = encodeMessage('hi', { senderName: 'Alice', senderAvatar: meta })
  const decoded = decodeMessage(wire)
  assert.equal(decoded.senderName, 'Alice')
  assert.deepEqual(decoded.senderAvatar, {
    id: 'att-avatar-1',
    serverAttachmentId: 'att-avatar-1',
    inputKey: 'avatar-key',
    originalPlaintextSize: 1234,
    mimeType: 'image/avif',
    purpose: 'user-avatar',
    roomId: ''
  })
  assert.equal(decoded.profileUpdate, false)

  const cleared = decodeMessage(encodeMessage('hi', { senderName: 'Alice', senderAvatar: null }))
  assert.equal(cleared.senderAvatar, null)
  assert.equal(decodeMessage('hi').senderAvatar, undefined)

  const control = decodeMessage(encodeMessage('', { senderName: 'Alice', senderAvatar: meta, profileUpdate: true }))
  assert.equal(control.profileUpdate, true)
  assert.equal(control.text, '')
  assert.equal(control.senderAvatar.serverAttachmentId, 'att-avatar-1')
})

test('malformed sender avatar metadata is ignored safely', () => {
  const wire = encodeMessage('hi', {
    senderAvatar: { id: 'bad id', inputKey: '', originalPlaintextSize: -1, mimeType: 'text/plain' }
  })
  assert.equal(decodeMessage(wire).senderAvatar, null)
})

test('attachment variant manifests and update envelopes round-trip', () => {
  const variant = {
    preset: 'small',
    serverAttachmentId: 'srv-small',
    inputKey: 'key-small',
    size: 500000,
    originalPlaintextSize: 500000,
    paddedSize: 524288,
    encryptedSize: 525000,
    mimeType: 'video/mp4',
    encrypted: true,
    videoBitrate: 1000000,
    videoCodec: 'VP9',
    audioCodec: 'Opus',
    extra: 'drop'
  }
  const wire = encodeMessage('clip', {
    attachments: [{
      id: 'att-1',
      serverAttachmentId: 'srv-high',
      inputKey: 'key-high',
      size: 2000000,
      paddedSize: 2097152,
      mimeType: 'video/mp4',
      videoPreset: 'high',
      videoCodec: 'avc',
      audioCodec: 'aac',
      variants: [variant]
    }]
  })
  const decoded = decodeMessage(wire)
  assert.equal(decoded.attachments[0].videoPreset, 'high')
  assert.equal(decoded.attachments[0].videoCodec, 'avc')
  assert.equal(decoded.attachments[0].audioCodec, 'aac')
  assert.deepEqual(decoded.attachments[0].variants, [{
    preset: 'small',
    serverAttachmentId: 'srv-small',
    name: undefined,
    mimeType: 'video/mp4',
    size: 500000,
    paddedSize: 524288,
    originalPlaintextSize: 500000,
    encryptedSize: 525000,
    inputKey: 'key-small',
    encrypted: true,
    videoBitrate: 1000000,
    videoCodec: 'vp9',
    audioCodec: 'opus'
  }].map((entry) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined))))

  const update = decodeMessage(encodeMessage('', {
    attachmentVariants: { attachmentId: 'att-1', variants: [variant] }
  }))
  assert.deepEqual(update.attachmentVariants, {
    attachmentId: 'att-1',
    variants: decoded.attachments[0].variants
  })
  assert.equal(update.text, '')
})
