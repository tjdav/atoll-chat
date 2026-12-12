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
  await db.put('attachments', 'a1', { id: 'a1', name: 'photo.jpg', mimeType: 'image/jpeg', size: 1200, roomId: 'r1', createdAt: 10 })
  await db.put('attachments', 'a2', { id: 'a2', name: 'plan.pdf', mimeType: 'application/pdf', size: 4096, roomId: 'r1', createdAt: 20 })
  await db.put('messages', 'm1', { id: 'm1', roomId: 'r1', plaintext: 'Read https://atoll.chat/security for details.', sender: 'Alice', createdAt: 30 })

  const { media, documents } = await indexRoomAttachments(db, 'r1')
  assert.equal(media.length, 1)
  assert.equal(media[0].id, 'a1')
  assert.equal(documents.length, 1)
  assert.equal(documents[0].id, 'a2')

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
    capabilities: { get: () => ({ extension_proxy_key: serverPub }) },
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
