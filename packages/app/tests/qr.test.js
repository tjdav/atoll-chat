import assert from 'node:assert/strict'
import { test } from 'node:test'

import { toQrDataUrl } from '../src/lib/qr.js'

test('links render as a PNG data URL', async () => {
  const url = await toQrDataUrl('https://atoll.chat/app/?rail=core.join&detail=join&id=ATOLL-42', { size: 120 })
  assert.match(url, /^data:image\/png;base64,/)
  assert.ok(url.length > 100)
})

test('empty input is rejected', async () => {
  await assert.rejects(toQrDataUrl(''))
})
