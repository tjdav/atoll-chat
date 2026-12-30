import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  attachmentFile,
  discardIncoming,
  incomingFiles,
  normalizeSharePayload,
  shareContent,
  startIncomingShare
} from '../src/lib/share/share.js'

test('normalizeSharePayload keeps text, url, and files', () => {
  const file = new File(['hello'], 'hello.txt', { type: 'text/plain' })
  assert.deepEqual(normalizeSharePayload({ title: 'Title', text: 'Body', url: 'https://atoll.chat', files: [file, null] }), {
    title: 'Title',
    text: 'Body',
    url: 'https://atoll.chat',
    files: [file]
  })
})

test('shareContent streams native files in chunks', async () => {
  const events = []
  const chunks = new Map()
  const native = {
    async beginShare(payload) { events.push(['begin', payload]); return { shareId: 'share-1' } },
    async beginShareFile(payload) {
      events.push(['file', payload])
      const fileId = `file-${chunks.size + 1}`
      chunks.set(fileId, [])
      return { fileId }
    },
    async appendShareFile(payload) { chunks.get(payload.fileId).push(Buffer.from(payload.data, 'base64').toString()); events.push(['append', payload.fileId]) },
    async launchShare(payload) { events.push(['launch', payload]); return { launched: true } },
    async cancelShare() { events.push(['cancel']) }
  }
  const file = new File([new Uint8Array(500_000).fill(65)], 'large.bin', { type: 'application/octet-stream' })
  const result = await shareContent({ text: 'See', url: 'https://atoll.chat', files: [file] }, { platform: 'android', native })
  assert.equal(result.method, 'native')
  assert.equal(events[0][1].text, 'See')
  assert.equal(events[0][1].url, 'https://atoll.chat')
  assert.equal(events.at(-1)[0], 'launch')
  assert.equal(chunks.get('file-1').length, 2)
  assert.equal(chunks.get('file-1').join('').length, 500_000)
})

test('shareContent falls back to Web Share and clipboard', async () => {
  const calls = []
  const navigator = {
    canShare: () => true,
    share: async (data) => { calls.push(data) },
    clipboard: { writeText: async (value) => { calls.push({ clipboard: value }) } }
  }
  const file = new File(['photo'], 'photo.png', { type: 'image/png' })
  const sharedFile = await shareContent({ title: 'Photo', files: [file] }, { platform: 'web', navigator })
  assert.equal(sharedFile.method, 'web')
  assert.equal(calls[0].files[0].name, 'photo.png')

  const navigatorNoFiles = {
    canShare: () => false,
    share: async () => { throw new Error('unsupported') },
    clipboard: { writeText: async (value) => { calls.push({ clipboard: value }) } }
  }
  const copied = await shareContent({ text: 'Look', url: 'https://atoll.chat' }, { platform: 'web', navigator: navigatorNoFiles })
  assert.equal(copied.method, 'clipboard')
  assert.deepEqual(calls.at(-1), { clipboard: 'Look\nhttps://atoll.chat' })
})

test('shareContent treats Web Share abort as cancelled and leaves clipboard alone', async () => {
  const navigator = {
    share: async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }) },
    clipboard: { writeText: async () => assert.fail('must not copy after cancel') }
  }
  const result = await shareContent({ url: 'https://atoll.chat' }, { platform: 'web', navigator })
  assert.equal(result.method, 'cancelled')
})

test('startIncomingShare delivers pending and live shares once', async () => {
  const listeners = []
  let pending = { id: 'cold-1', text: 'cold', files: [], errors: [] }
  const acknowledged = []
  let removed = false
  const native = {
    async addListener(event, handler) {
      assert.equal(event, 'shareReceived')
      listeners.push(handler)
      return { async remove() { removed = true } }
    },
    async takePendingShare() { const value = { share: pending }; pending = null; return value },
    async acknowledgeShare({ id }) { acknowledged.push(id) }
  }
  const received = []
  const stop = await startIncomingShare((payload) => received.push(payload), { platform: 'android', native })
  assert.deepEqual(received.map((entry) => entry.id), ['cold-1'])
  assert.deepEqual(acknowledged, ['cold-1'])
  listeners[0]({ id: 'live-1', text: 'live', files: [], errors: [] })
  listeners[0]({ id: 'live-1', text: 'duplicate', files: [], errors: [] })
  assert.deepEqual(received.map((entry) => entry.id), ['cold-1', 'live-1'])
  stop()
  assert.equal(removed, true)
})

test('incomingFiles reads native file descriptors and map endpoints to Files', async () => {
  const fetchCalls = []
  const payload = {
    id: 'share-1',
    files: [
      { name: 'a.txt', mimeType: 'text/plain', path: '/cache/a.txt', size: 5 },
      { name: 'b.bin', mimeType: 'application/octet-stream', url: 'data:application/octet-stream;base64,AA==', size: 1 }
    ]
  }
  const files = await incomingFiles(payload, {
    convertFileSrc: (path) => `local://${path}`,
    fetch: async (url) => {
      fetchCalls.push(url)
      return { ok: true, blob: async () => new Blob(['hello']) }
    }
  })
  assert.deepEqual(fetchCalls, ['local:///cache/a.txt', 'data:application/octet-stream;base64,AA=='])
  assert.equal(files.length, 2)
  assert.equal(files[0].name, 'a.txt')
  assert.equal(files[0].type, 'text/plain')
  assert.equal(await files[0].text(), 'hello')
})

test('discardIncoming cleans native temporary share files', async () => {
  const discarded = []
  const native = { async discardShare({ id }) { discarded.push(id) } }
  await discardIncoming({ id: 'share-7' }, { platform: 'android', native })
  assert.deepEqual(discarded, ['share-7'])
})

test('attachmentFile uses cached bytes before decrypting again', async () => {
  const cache = new Map([['a1', new Uint8Array([1, 2, 3])]])
  const blobCache = { get: (id) => cache.get(id) ?? null }
  let downloaded = 0
  const chat = {
    downloadAttachment: async () => { downloaded += 1; return { bytes: new Uint8Array([9]) } }
  }
  const file = await attachmentFile(chat, blobCache, { id: 'a1', name: 'photo.png', mimeType: 'image/png' })
  assert.equal(downloaded, 0)
  assert.equal(file.name, 'photo.png')
  assert.equal(file.type, 'image/png')
  assert.equal(file.size, 3)
  const missing = await attachmentFile(chat, blobCache, { id: 'a2', name: 'doc.pdf', mimeType: 'application/pdf' })
  assert.equal(downloaded, 1)
  assert.equal(missing.name, 'doc.pdf')
})
