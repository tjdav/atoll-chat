import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (relative) => readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), 'utf8')

test('ui-spinner keeps animating under reduced motion instead of freezing', () => {
  const source = read('../ui/components/ui-spinner.html')
  assert.match(source, /@keyframes ui-spinner-rotate/)
  assert.match(source, /prefers-reduced-motion: reduce[\s\S]*animation-duration: 1\.6s/)
  assert.doesNotMatch(source, /prefers-reduced-motion: reduce[\s\S]*animation:\s*none/)
})

test('chat detail room-ready banner uses the shared ui-spinner in pending state only', () => {
  const source = read('src/extensions/chat/components/chat-detail-view.html')
  assert.match(source, /<ui-spinner[^>]*size="sm"[^>]*hidden="\{\{ hideRoomStatusSpinner \}\}"/)
  assert.match(source, /hideRoomStatusSpinner: \(\{ state \}\) => state\.roomStatus !== 'pending'/)
})
