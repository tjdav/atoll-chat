import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import mediaPlugin from '../src/plugins/media-plugin.js'

test('media plugin exposes the client facade and a server stub', async () => {
  const server = mediaPlugin.server.context(testContext({}))(testContext({}))
  assert.equal(typeof server.processAttachment, 'function')
  assert.deepEqual(await server.extractMetadataThumbnails(), [])
  assert.deepEqual(server.capabilities(), { webCodecs: false })

  const client = (await mediaPlugin.client.context(testContext({})))(testContext({}))
  for (const method of [
    'processAttachment',
    'extractMetadataThumbnails',
    'extractMetadataThumbnail',
    'extractPoster',
    'generateThumbnail',
    'transcodeVideo',
    'capabilities'
  ]) {
    assert.equal(typeof client[method], 'function', method)
  }
  assert.equal(typeof client.capabilities().webCodecs, 'boolean')
  const file = new Blob([readFileSync(new URL('./fixtures/sample-cover.mp4', import.meta.url))], { type: 'video/mp4' })
  const thumbnails = await client.extractMetadataThumbnails(file)
  assert.equal(thumbnails.length, 1)
  assert.equal(thumbnails[0].mimeType, 'image/jpeg')
})
