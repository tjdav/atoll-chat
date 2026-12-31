import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (relative) => readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), 'utf8')

test('ui-spinner keeps animating under reduced motion instead of freezing', () => {
  const source = read('../ui/components/ui-spinner.html')
  assert.match(source, /@keyframes ui-spinner-rotate/)
  assert.match(source, /prefers-reduced-motion: reduce[\s\S]*animation-duration: 1\.6s !important/)
  assert.match(source, /prefers-reduced-motion: reduce[\s\S]*animation-iteration-count: infinite !important/)
  assert.doesNotMatch(source, /prefers-reduced-motion: reduce[\s\S]*animation:\s*none/)
  const base = read('../ui/styles/base.css')
  assert.match(base, /@keyframes ui-spinner-rotate \{[\s\S]*rotate\(360deg\)/)
})

test('chat detail room-ready banner uses the shared ui-spinner in pending state only', () => {
  const source = read('src/extensions/chat/components/chat-detail-view.html')
  assert.match(source, /<ui-spinner[^>]*size="sm"[^>]*hidden="\{\{ hideRoomStatusSpinner \}\}"/)
  assert.match(source, /hideRoomStatusSpinner: \(\{ state \}\) => state\.roomStatus !== 'pending'/)
})

test('media viewer centers the spinner and exposes video unmute/error controls', () => {
  const source = read('src/extensions/media/components/media-viewer-panel.html')
  assert.match(source, /\.media-viewer__loading \{[^}]*top: 50%; left: 50%;[^}]*translate\(-50%, -50%\)/)
  assert.match(source, /class="media-viewer__unmute"[^>]*ref="unmuteBtn"/)
  assert.match(source, /class="media-viewer__error"[^>]*role="alert"/)
  assert.match(source, /i18n\.t\('mediaviewerpanel\.video\.unmute'\)/)
  assert.match(source, /i18n\.t\('mediaviewerpanel\.video\.loadFailed'\)/)
  assert.match(source, /i18n\.t\('mediaviewerpanel\.video\.retry'\)/)
})
