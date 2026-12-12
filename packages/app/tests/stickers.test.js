import assert from 'node:assert/strict'
import { test } from 'node:test'

import { findSticker, loadStickerPack, resetStickerCache } from '../src/lib/stickers/loader.js'

const manifest = {
  id: 'atoll-default',
  name: 'Atoll',
  version: 1,
  stickers: [
    { id: 'wave', file: '/stickers/wave.svg', name: 'Hello', tags: ['hi'] },
    { id: 'laugh', file: '/stickers/laugh.svg', name: 'Laughing', tags: ['lol'] }
  ]
}

test('the bundled pack loads once and is cached', async () => {
  resetStickerCache()
  let calls = 0
  const fetchImpl = async (url) => {
    calls += 1
    assert.equal(url, '/stickers/manifest.json')
    return { ok: true, json: async () => manifest }
  }

  assert.deepEqual(await loadStickerPack(fetchImpl), manifest)
  assert.deepEqual(await loadStickerPack(fetchImpl), manifest)
  assert.equal(calls, 1)
})

test('a failed load is not cached', async () => {
  resetStickerCache()
  assert.equal(await loadStickerPack(async () => ({ ok: false })), null)
  assert.equal(await loadStickerPack(async () => { throw new Error('offline') }), null)
  assert.equal(await loadStickerPack(undefined), null)
})

test('sticker references resolve against the pack', () => {
  assert.equal(findSticker(manifest, 'atoll-default', 'wave').file, '/stickers/wave.svg')
  assert.equal(findSticker(manifest, 'atoll-default', 'missing'), null)
  assert.equal(findSticker(manifest, 'other-pack', 'wave'), null)
  assert.equal(findSticker(null, 'atoll-default', 'wave'), null)
})
