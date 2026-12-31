import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('bot room members show handle subtitles and bot message chips expose signature status', () => {
  const members = readFileSync(new URL('../src/extensions/chat/components/chat-room-members-modal.html', import.meta.url), 'utf8')
  assert.match(members, /profile\.dataset\.bot = 'true'/)
  assert.match(members, /profile\.setAttribute\('subtitle', `@\$\{item\.handle\}`\)/)

  const thread = readFileSync(new URL('../src/extensions/chat/components/chat-thread-view.html', import.meta.url), 'utf8')
  assert.match(thread, /chat\.botVerified/)
  assert.match(thread, /chat\.botUnverified/)
  assert.match(thread, /chat\.botInvalidSignature/)
  assert.match(thread, /chip\.setAttribute\('aria-label'/)

  const en = readFileSync(new URL('../src/locales/en.js', import.meta.url), 'utf8')
  const fr = readFileSync(new URL('../src/locales/fr.js', import.meta.url), 'utf8')
  for (const key of ['chat.botVerified', 'chat.botUnverified', 'chat.botInvalidSignature']) {
    assert.match(en, new RegExp(`'${key.replace('.', '\\.')}'`))
    assert.match(fr, new RegExp(`'${key.replace('.', '\\.')}'`))
  }
})
