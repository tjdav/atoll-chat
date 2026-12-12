import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ALLOWED_TAGS } from '../src/lib/markdown/config.js'
import { escapeHtml, parseMarkdown, renderMarkdown } from '../src/lib/markdown/render.js'

test('parseMarkdown renders the supported subset', async () => {
  assert.equal(await parseMarkdown('**bold**'), '<strong>bold</strong>')
  assert.equal(await parseMarkdown('*italic*'), '<em>italic</em>')
  assert.equal(await parseMarkdown('~~strike~~'), '<del>strike</del>')
  assert.equal(await parseMarkdown('`code`'), '<code>code</code>')
  assert.equal(await parseMarkdown('[link](https://example.com)'), '<a href="https://example.com">link</a>')
  assert.equal(await parseMarkdown('- one\n- two'), '<ul><li>one</li><li>two</li></ul>')
  assert.equal(await parseMarkdown('1. one\n2. two'), '<ol><li>one</li><li>two</li></ol>')
  assert.equal(await parseMarkdown('> quoted'), '<blockquote>quoted</blockquote>')
})

test('unsupported constructs are excluded from the sanitizer allowlist', async () => {
  assert.match(await parseMarkdown('# not a heading'), /not a heading/)
  assert.equal(ALLOWED_TAGS.includes('h1'), false)
  assert.equal(ALLOWED_TAGS.includes('img'), false)
})

test('escapeHtml neutralizes markup', () => {
  assert.equal(
    escapeHtml('<img src="x" onerror="alert(1)">'),
    '&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;'
  )
})

test('renderMarkdown falls back to escaped text without a DOM', async () => {
  // DOMPurify needs a browser; the Node fallback must still be safe.
  assert.equal(
    await renderMarkdown('<script>alert(1)</script>'),
    '&lt;script&gt;alert(1)&lt;/script&gt;'
  )
})
