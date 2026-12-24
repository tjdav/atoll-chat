import assert from 'node:assert/strict'
import { test } from 'node:test'

import { previewForMessage, summarizeRoom } from '../src/lib/chat/room-summary.js'

const msg = (id, overrides = {}) => ({
  message_id: id,
  room_id: 'r1',
  sender_id: 'u-bob',
  plaintext: '',
  created_at: Number(id.replace(/\D/g, '')) || 0,
  deleted_at: null,
  ...overrides
})

test('previews map text, media, voice, stickers and files', () => {
  assert.equal(previewForMessage({ plaintext: ' hello ' }), 'hello')
  assert.equal(previewForMessage({ plaintext: '' }, [{ mimeType: 'image/webp' }]), '📷 Photo')
  assert.equal(previewForMessage({ plaintext: '' }, [{ mimeType: 'video/mp4' }]), '📹 Video')
  assert.equal(previewForMessage({ plaintext: '' }, [{ mimeType: 'audio/webm' }]), '🎤 Voice message')
  assert.equal(previewForMessage({ plaintext: '' }, [{ mimeType: 'application/pdf', name: 'notes.pdf' }]), '📎 notes.pdf')
  assert.equal(previewForMessage({ plaintext: '', voice: { durationMs: 15_400 } }), '🎤 0:15')
  assert.equal(previewForMessage({ plaintext: '', voice: JSON.stringify({ durationMs: 61_000 }) }), '🎤 1:01')
  assert.equal(previewForMessage({ plaintext: '', sticker: { pack_id: 'p', sticker_id: 's' } }), 'Sticker')
  assert.equal(previewForMessage({ plaintext: '' }), '')
})

test('unread and mentions ignore own and tombstoned messages', () => {
  const rows = [
    msg('m1', { sender_id: 'u-bob' }),
    msg('m2', { sender_id: 'u-chat' }),
    msg('m3', { sender_id: 'u-bob', deleted_at: 5 }),
    msg('m4', { sender_id: 'u-bob', mentions: JSON.stringify([{ user_id: 'u-chat' }]), sticker: { pack_id: 'p', sticker_id: 's' } })
  ]
  const summary = summarizeRoom(rows, { selfId: 'u-chat' })
  assert.equal(summary.unread, 2)
  assert.equal(summary.mention, true)

  // Everything before the read marker is read; the marker itself is too.
  assert.deepEqual(summarizeRoom(rows, { selfId: 'u-chat', lastReadMessageId: 'm4' }), {
    unread: 0,
    mention: false,
    preview: 'Sticker'
  })
})

test("local own messages stored as 'You' are ignored with a session id", () => {
  const rows = [
    msg('m1', { sender_id: 'u-bob', plaintext: 'hello' }),
    msg('m2', { sender_id: 'You', plaintext: 'mine', mentions: JSON.stringify([{ user_id: 'u-chat' }]) })
  ]
  assert.deepEqual(summarizeRoom(rows, { selfId: 'u-chat' }), {
    unread: 1,
    mention: false,
    preview: 'mine'
  })
})

test('the preview falls back from a tombstone to the previous live message', () => {
  const rows = [
    msg('m1', { plaintext: 'first' }),
    msg('m2', { plaintext: 'deleted', deleted_at: 1 })
  ]
  assert.equal(summarizeRoom(rows).preview, 'first')
  assert.equal(summarizeRoom([msg('m3', { plaintext: 'x'.repeat(300) })]).preview.length, 120)
})

test('attachment previews come from the per-message lookup', () => {
  const attachments = new Map([
    ['m1', [{ mimeType: 'image/png' }]]
  ])
  const rows = [
    msg('m1', { sender_id: 'u-bob' }),
    msg('m2', { sender_id: 'u-chat', plaintext: 'mine' })
  ]
  const summary = summarizeRoom(rows, { selfId: 'u-chat', attachmentsByMessage: attachments })
  assert.equal(summary.preview, 'mine')
  const firstOnly = summarizeRoom([rows[0]], { attachmentsByMessage: attachments })
  assert.equal(firstOnly.preview, '📷 Photo')
})
