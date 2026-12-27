import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildMessagePreviewPayload,
  MESSAGE_PREVIEW_MAX_CHARS,
  MESSAGE_PREVIEW_TTL_MS,
  normalizePreviewText,
  previewContentForMessage
} from '../src/lib/notifications/message-preview.js'

test('normalizePreviewText collapses lines and strips basic markdown', () => {
  assert.equal(normalizePreviewText('  **Hello**\n\n  [world](https://example.test)  '), 'Hello world')
  assert.equal(normalizePreviewText('## Heading\n- first\n`code`'), 'Heading first code')
  assert.equal(normalizePreviewText('   '), '')
  const long = normalizePreviewText('a'.repeat(MESSAGE_PREVIEW_MAX_CHARS + 20))
  assert.equal(Array.from(long).length, MESSAGE_PREVIEW_MAX_CHARS)
  assert.ok(long.endsWith('…'))
})

test('previewContentForMessage maps rich types and suppresses disappearing bodies', () => {
  assert.deepEqual(previewContentForMessage({ plaintext: 'hi' }), { previewKind: 'text', text: 'hi' })
  assert.deepEqual(previewContentForMessage({ attachments: [{ mimeType: 'image/png' }] }), { previewKind: 'photo', text: '' })
  assert.deepEqual(previewContentForMessage({ attachments: [{ mimeType: 'video/mp4' }] }), { previewKind: 'video', text: '' })
  assert.deepEqual(previewContentForMessage({ attachments: [{ mimeType: 'application/pdf' }] }), { previewKind: 'attachment', text: '' })
  assert.deepEqual(previewContentForMessage({ voice: { durationMs: 1000 } }), { previewKind: 'voice', text: '' })
  assert.deepEqual(previewContentForMessage({ sticker: { pack_id: 'p', sticker_id: 's' } }), { previewKind: 'generic', text: '' })
  assert.deepEqual(previewContentForMessage({ plaintext: 'secret', disappearing: true }), { previewKind: 'generic', text: '' })
})

test('buildMessagePreviewPayload carries bounded metadata and a five minute expiry', () => {
  const now = Date.parse('2026-12-27T12:00:00.000Z')
  const { previewId, payload, expiresAt } = buildMessagePreviewPayload({
    previewId: 'preview-1',
    roomId: 'room-1',
    senderName: '  Alice   Morgan ',
    roomName: 'Design Team',
    direct: false,
    plaintext: '  **Ship it**  ',
    now
  })
  assert.equal(previewId, 'preview-1')
  assert.equal(expiresAt, new Date(now + MESSAGE_PREVIEW_TTL_MS).toISOString())
  assert.equal(payload.expiresAt, expiresAt)
  assert.equal(payload.senderName, 'Alice Morgan')
  assert.equal(payload.roomName, 'Design Team')
  assert.equal(payload.direct, false)
  assert.equal(payload.previewKind, 'text')
  assert.equal(payload.text, 'Ship it')
  assert.equal(payload.kind, 'message')
  assert.equal(payload.v, 2)
})
