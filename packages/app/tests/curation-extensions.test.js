import test from 'node:test'
import assert from 'node:assert/strict'
import { x25519 } from '@noble/curves/ed25519.js'
import {
  extractLinks,
  classifyAttachment,
  indexRoomAttachments,
  indexRoomLinks,
  fetchLinkPreview
} from '../src/lib/curation.js'
import { createMemoryKv } from './helpers/memory-kv.js'

test('extractLinks extracts unique normalized http(s) URLs and strips trailing punctuation', () => {
  const links = extractLinks('Check https://atoll.chat/docs. Also http://example.org/a?b=1, and https://atoll.chat/docs!')
  assert.equal(links.length, 2)
  assert.equal(links[0].url, 'https://atoll.chat/docs')
  assert.equal(links[0].hostname, 'atoll.chat')
  assert.equal(links[1].url, 'http://example.org/a?b=1')
})

test('classifyAttachment separates media (image/video/audio) from documents', () => {
  assert.equal(classifyAttachment({ mimeType: 'image/png', name: 'pic.png' }), 'media')
  assert.equal(classifyAttachment({ mimeType: 'video/mp4', name: 'clip.mp4' }), 'media')
  assert.equal(classifyAttachment({ mimeType: 'audio/ogg', name: 'voice.ogg' }), 'media')
  assert.equal(classifyAttachment({ mimeType: 'application/pdf', name: 'spec.pdf' }), 'document')
  assert.equal(classifyAttachment({ mimeType: 'text/plain', name: 'notes.txt' }), 'document')
})

test('indexRoomAttachments and indexRoomLinks index encrypted per-user storage records', async () => {
  const db = createMemoryKv()
  await db.put('attachments', 'a1', { id: 'a1', name: 'photo.jpg', mimeType: 'image/jpeg', size: 1200, roomId: 'r1', messageId: 'm1', createdAt: 10 })
  await db.put('attachments', 'a2', { id: 'a2', name: 'plan.pdf', mimeType: 'application/pdf', size: 4096, roomId: 'r1', messageId: 'm1', createdAt: 20 })
  await db.put('attachments', 'a3', { id: 'a3', name: 'music.mp3', mimeType: 'audio/mpeg', size: 8192, roomId: 'r1', messageId: 'm1', createdAt: 25 })
  await db.put('attachments', 'a4', { id: 'a4', name: 'voice-1.webm', mimeType: 'audio/webm', size: 2048, roomId: 'r1', messageId: 'm3', createdAt: 40 })
  await db.put('attachments', 'a5', { id: 'a5', name: 'notes.pdf', mimeType: 'application/pdf', size: 1024, roomId: 'r1', messageId: 'm3', createdAt: 41 })
  await db.put('attachments', 'a6', { id: 'a6', name: 'local-only.png', mimeType: 'image/png', size: 10, roomId: 'r1', messageId: null, createdAt: 50 })
  await db.put('messages', 'm1', { id: 'm1', roomId: 'r1', plaintext: 'Read https://atoll.chat/security for details.', sender: 'Alice', createdAt: 30 })
  await db.put('messages', 'm3', { id: 'm3', roomId: 'r1', plaintext: '', sender: 'Alice', voice: { durationMs: 1500, peaks: [0.2] }, createdAt: 40 })

  const { media, documents } = await indexRoomAttachments(db, 'r1')
  assert.deepEqual(media.map((item) => item.id), ['a3', 'a1'])
  assert.deepEqual(documents.map((item) => item.id), ['a5', 'a2'])

  const links = await indexRoomLinks(db, 'r1')
  assert.equal(links.length, 1)
  assert.equal(links[0].url, 'https://atoll.chat/security')
  assert.equal(links[0].sender, 'Alice')

  await db.destroy()
})

test('fetchLinkPreview posts a sealed request when the proxy key is advertised', async () => {
  const serverPub = Buffer.from(x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))).toString('base64')
  let capturedBody = null

  const preview = await fetchLinkPreview('https://atoll.chat/docs', {
    capabilities: { get: () => ({ extension_proxy_key: serverPub, link_preview_proxy_enabled: true }) },
    fetchFn: async (url, opts) => {
      assert.equal(url, '/api/v1/link-preview/proxy')
      capturedBody = JSON.parse(opts.body)
      // Fail the fetch after capturing: the fallback card must still return.
      return { ok: false, status: 502 }
    }
  })

  assert.ok(capturedBody.ephemeral_pubkey)
  assert.ok(capturedBody.nonce)
  assert.ok(capturedBody.ciphertext)
  assert.equal(preview.sealed, false)
  assert.equal(preview.title, 'atoll.chat')
  assert.equal(preview.hostname, 'atoll.chat')
})

test('fetchLinkPreview skips the proxy when link previews are disabled', async () => {
  const serverPub = Buffer.from(x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))).toString('base64')
  let called = false

  const preview = await fetchLinkPreview('https://atoll.chat/docs', {
    capabilities: { get: () => ({ extension_proxy_key: serverPub, link_preview_proxy_enabled: false }) },
    fetchFn: async () => {
      called = true
      throw new Error('proxy must not be called')
    }
  })

  assert.equal(called, false)
  assert.equal(preview.sealed, false)
  assert.equal(preview.title, 'atoll.chat')
})
