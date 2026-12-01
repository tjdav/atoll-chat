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
import { createUserDatabase } from '../src/lib/storage/idb-store.js'
import { seal, open } from '../src/lib/x25519-envelope.js'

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
  const db = createUserDatabase('u-curation-test', { backend: 'memory' })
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

test('fetchLinkPreview seals request with X25519 link-preview-v1 when link_preview_key is present', async () => {
  const serverPriv = crypto.getRandomValues(new Uint8Array(32))
  const serverPub = x25519.getPublicKey(serverPriv)
  let capturedBody = null

  const preview = await fetchLinkPreview('https://atoll.chat/docs', {
    capabilities: { get: () => ({ link_preview_key: serverPub }) },
    chat: { linkPreview: (url, pub) => seal({ url }, pub, 'link-preview-v1') },
    fetchFn: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body)
      return {
        ok: true,
        json: async () => ({ title: 'Atoll Docs', description: 'End-to-end encrypted chat docs' })
      }
    }
  })

  assert.equal(preview.sealed, true)
  assert.equal(preview.title, 'Atoll Docs')
  assert.ok(capturedBody.ephemeral_pubkey)
  const decrypted = JSON.parse(await open(capturedBody, serverPriv, 'link-preview-v1'))
  assert.equal(decrypted.url, 'https://atoll.chat/docs')
})
