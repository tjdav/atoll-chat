import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCurationStore, toAttachmentMeta, toAttachmentRow } from '../src/lib/storage/curation-store.js'

const createRepo = (rows, key) => ({
  all: async () => [...rows.values()],
  get: async (id) => rows.get(id) ?? null,
  upsert: async (row) => { rows.set(row[key], row) },
  remove: async (id) => { rows.delete(id) },
  clear: async () => rows.clear()
})

const createSqlite = () => {
  const rows = new Map()
  const messageRows = new Map()
  return {
    rows,
    messageRows,
    sqlite: {
      repos: {
        attachments: createRepo(rows, 'attachment_id'),
        messages: createRepo(messageRows, 'message_id')
      }
    }
  }
}

const createLegacy = () => {
  const blobs = new Map()
  return {
    blobs: { get: async (id) => blobs.get(id) ?? null },
    storedBlobs: blobs,
    getAll: async () => [],
    get: async () => null,
    put: async () => {},
    delete: async () => {}
  }
}

test('attachment metadata round-trips through the row mapping', () => {
  const meta = {
    id: 'a1',
    serverAttachmentId: 's1',
    name: 'photo.png',
    mimeType: 'image/png',
    size: 2048,
    duration: 42.5,
    paddedSize: 65536,
    inputKey: 'a2V5',
    thumbnailMimeType: 'image/webp',
    thumbnailData: 'data:image/jpeg;base64,/9j/AA==',
    roomId: 'r1',
    videoPreset: 'high',
    videoCodec: 'avc',
    audioCodec: 'aac',
    variants: [{
      preset: 'small',
      serverAttachmentId: 's-small',
      inputKey: 'a2V5LXNtYWxs',
      size: 512,
      originalPlaintextSize: 512,
      paddedSize: 65536,
      encryptedSize: 66000,
      mimeType: 'video/mp4',
      encrypted: true
    }],
    createdAt: 12345
  }
  const row = toAttachmentRow(meta)
  assert.equal(row.attachment_id, 'a1')
  assert.equal(row.file_id, 's1')
  assert.equal(row.file_size, 2048)
  assert.equal(row.duration_seconds, 42.5)
  assert.equal(row.padded_size, 65536)
  assert.equal(row.content_type, 'image/png')
  assert.equal(row.file_name, 'photo.png')
  // Local-only attachments (no owning message) are stored as NULL.
  assert.equal(row.message_id, null)
  assert.equal(row.created_at, 12345)
  assert.equal(row.thumbnail_mime_type, 'image/webp')
  assert.equal(row.thumbnail_data, 'data:image/jpeg;base64,/9j/AA==')
  assert.equal(row.video_preset, 'high')
  assert.equal(row.video_codec, 'avc')
  assert.equal(row.audio_codec, 'aac')
  assert.equal(JSON.parse(row.variants)[0].preset, 'small')

  const restored = toAttachmentMeta(row)
  assert.equal(restored.id, 'a1')
  assert.equal(restored.serverAttachmentId, 's1')
  assert.equal(restored.name, 'photo.png')
  assert.equal(restored.size, 2048)
  assert.equal(restored.duration, 42.5)
  assert.equal(restored.paddedSize, 65536)
  assert.equal(restored.inputKey, 'a2V5')
  assert.equal(restored.thumbnailMimeType, 'image/webp')
  assert.equal(restored.thumbnailData, 'data:image/jpeg;base64,/9j/AA==')
  assert.equal(restored.videoPreset, 'high')
  assert.equal(restored.videoCodec, 'avc')
  assert.equal(restored.audioCodec, 'aac')
  assert.equal(restored.variants[0].preset, 'small')
  assert.equal(restored.variants[0].serverAttachmentId, 's-small')
  assert.equal(restored.createdAt, 12345)
})

test('the SQLite-backed store mirrors the legacy API', async () => {
  const { rows, sqlite } = createSqlite()
  const legacy = createLegacy()
  const store = createCurationStore({ legacy, sqlite })

  await store.put('attachments', 'a1', { id: 'a1', name: 'doc.txt', mimeType: 'text/plain', size: 10, paddedSize: 65536 })
  assert.ok(rows.has('a1'))

  const all = await store.getAll('attachments')
  assert.equal(all.length, 1)
  assert.equal(all[0].name, 'doc.txt')

  assert.equal((await store.get('attachments', 'a1')).id, 'a1')
  await store.delete('attachments', 'a1')
  assert.equal(await store.get('attachments', 'a1'), null)

  await store.put('attachments', 'a2', { id: 'a2' })
  await store.clear('attachments')
  assert.equal(rows.size, 0)
})

test('messages are served from SQLite as plaintext summaries', async () => {
  const { messageRows, sqlite } = createSqlite()
  messageRows.set('m1', {
    message_id: 'm1',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: 'see https://atoll.chat/docs',
    created_at: 42
  })
  messageRows.set('m2', {
    message_id: 'm2',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: '',
    voice: '{"durationMs":1200}',
    created_at: 43
  })
  const store = createCurationStore({ legacy: createLegacy(), sqlite })

  const messages = await store.getAll('messages')
  assert.deepEqual(messages, [{
    id: 'm1',
    roomId: 'r1',
    plaintext: 'see https://atoll.chat/docs',
    sender: 'u2',
    voice: false,
    createdAt: 42
  }, {
    id: 'm2',
    roomId: 'r1',
    plaintext: '',
    sender: 'u2',
    voice: true,
    createdAt: 43
  }])
  assert.equal((await store.get('messages', 'm1')).id, 'm1')
})

test('without a SQLite backend the legacy handle is returned unchanged', () => {
  const legacy = createLegacy()
  assert.equal(createCurationStore({ legacy, sqlite: null }), legacy)
})
