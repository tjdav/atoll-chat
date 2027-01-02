import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const CODE_DIRS = ['packages/ui/styles', 'packages/ui/components', 'packages/app/src', 'packages/design/src']

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return walk(path)
  return /\.(html|css|js)$/.test(path) ? [path] : []
})

const codeFiles = CODE_DIRS.flatMap((dir) => walk(join(ROOT, dir)))
const read = (path) => readFileSync(path, 'utf8')
const stripComments = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')

const RUNTIME_PROP = /^--(chat-|mobile-back-inset$)/

test('token references resolve to definitions or documented runtime metrics', () => {
  const tokenText = read(join(ROOT, 'packages/ui/styles/tokens.css'))
  const defs = new Set([...tokenText.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
  for (const file of codeFiles) {
    if (!file.endsWith('.html') && !file.endsWith('.css')) continue
    for (const m of stripComments(read(file)).matchAll(/(--[a-z0-9-]+)\s*:/g)) defs.add(m[1])
  }
  const missing = new Map()
  for (const file of codeFiles) {
    if (!file.endsWith('.html') && !file.endsWith('.css')) continue
    const text = stripComments(read(file))
    for (const m of text.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
      const name = m[1]
      if (defs.has(name) || RUNTIME_PROP.test(name)) continue
      if (!missing.has(name)) missing.set(name, relative(ROOT, file))
    }
  }
  assert.deepEqual([...missing.entries()], [], `undefined CSS custom properties:\n${[...missing.entries()].map(([k, v]) => `${k} (${v})`).join('\n')}`)
})

test('no raw colors outside token definitions', () => {
  const pattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/g
  const offenders = []
  for (const file of codeFiles) {
    if (!file.endsWith('.html') && !file.endsWith('.css')) continue
    if (file.endsWith('packages/ui/styles/tokens.css')) continue
    // theme-color metas cannot read CSS custom properties; brand-icons.test.js checks their token values.
    const text = stripComments(read(file)).replace(/<meta\s+name="theme-color"[^>]*>/g, '')
    for (const m of text.matchAll(pattern)) offenders.push(`${relative(ROOT, file)}: ${m[0]}`)
  }
  assert.deepEqual(offenders, [], `raw colors found:\n${offenders.slice(0, 20).join('\n')}`)
})

test('legacy token aliases are not used in code', () => {
  const pattern = /var\(\s*--(?:accent-|surface-[0-3]\b|border-1\b|divider\b|text-(?:primary|muted|inverse)\b|radius-(?:md|lg|xl|full)\b|shadow-[123]\b|space-[579]\b|fs-)/g
  const offenders = []
  for (const file of codeFiles) {
    if (!file.endsWith('.html') && !file.endsWith('.css')) continue
    for (const m of stripComments(read(file)).matchAll(pattern)) offenders.push(`${relative(ROOT, file)}: ${m[0]}`)
  }
  assert.deepEqual(offenders, [], `legacy tokens found:\n${offenders.slice(0, 20).join('\n')}`)
})

test('no text below 12px', () => {
  const offenders = []
  for (const file of codeFiles) {
    if (!file.endsWith('.html') && !file.endsWith('.css')) continue
    const text = stripComments(read(file))
    for (const m of text.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      if (Number(m[1]) < 12) offenders.push(`${relative(ROOT, file)}: ${m[0]}`)
    }
  }
  assert.deepEqual(offenders, [], `sub-12px text found:\n${offenders.slice(0, 20).join('\n')}`)
})

test('literal ui-icon names are registered in the Solar map', async () => {
  const { SOLAR_ICONS } = await import('../src/lib/icons/solar-map.js')
  const known = new Set(Object.keys(SOLAR_ICONS))
  const missing = new Map()
  for (const file of codeFiles) {
    if (!file.endsWith('.html')) continue
    const text = stripComments(read(file))
    for (const m of text.matchAll(/<ui-icon[^>]*\bname="([^"{}]+)"/g)) {
      if (!known.has(m[1])) {
        if (!missing.has(m[1])) missing.set(m[1], relative(ROOT, file))
      }
    }
  }
  assert.deepEqual([...missing.entries()], [], `unregistered icons:\n${[...missing.entries()].map(([k, v]) => `${k} (${v})`).join('\n')}`)
})

test('every canonical Solar icon has bold-duotone and bold variants', async () => {
  const { SOLAR_ICONS, SOLAR_FILLED_ICONS, SOLAR_BOLD_ICONS } = await import('../src/lib/icons/solar-map.js')
  const names = Object.keys(SOLAR_ICONS)
  assert.deepEqual(Object.keys(SOLAR_BOLD_ICONS).sort(), [...names].sort())
  assert.equal(SOLAR_FILLED_ICONS, SOLAR_BOLD_ICONS)
  const { getIconModule } = await import('../src/lib/icons/index.js')
  for (const name of names) {
    assert.match(getIconModule(name), /-bold-duotone/, `${name} default should be bold-duotone`)
    assert.match(getIconModule(name, 'bold-duotone'), /-bold-duotone/, `${name} inactive should be bold-duotone`)
    assert.match(getIconModule(name, 'bold'), /-bold(?=["\s>])/, `${name} active should be bold`)
    assert.match(getIconModule(name, 'filled'), /-bold(?=["\s>])/, `${name} filled alias should be bold`)
    assert.doesNotMatch(getIconModule(name, 'bold'), /-bold-duotone/, `${name} active must not alias bold-duotone`)
    assert.match(getIconModule(name, 'legacy'), /-bold-duotone/, `${name} unknown variant should fall back to bold-duotone`)
  }
})

test('line-duotone is retired from first-party source', () => {
  const offenders = []
  for (const file of codeFiles) {
    if (read(file).includes('line-duotone')) offenders.push(relative(ROOT, file))
  }
  assert.deepEqual(offenders, [], `line-duotone references found:\n${offenders.join('\n')}`)
})

test('design spec and gap register stay in sync', () => {
  const specPath = join(ROOT, 'docs/specs/atoll-design-spec.md')
  const gapsPath = join(ROOT, 'docs/specs/atoll-design-gaps.md')
  if (!existsSync(specPath) || !existsSync(gapsPath)) return
  const spec = read(specPath)
  const gaps = read(gapsPath)
  const blocks = spec.split(/\n(?=- )/)
  const defs = new Map()
  for (const block of blocks) {
    const m = block.match(/^- (?:\*\*)?(?:\[A\] )?(ADS-[A-Z]+-[A-Z0-9-]+)/)
    if (!m) continue
    const tag = block.match(/\*\(Verify: ([^)]+)\)\*/)
    assert.ok(tag, `requirement ${m[1]} is missing a verification tag`)
    assert.ok(!defs.has(m[1]), `duplicate requirement id ${m[1]}`)
    defs.set(m[1], tag[1])
  }
  const gapIds = [...gaps.matchAll(/\| (GAP-[A-Z0-9]+-\d+) \|/g)].map((m) => m[1])
  assert.equal(new Set(gapIds).size, gapIds.length, 'duplicate gap ids')
  const referenced = new Set([...gaps.matchAll(/ADS-[A-Z]+-[A-Z0-9-]+/g)].map((m) => m[0]))
  const unknown = [...referenced].filter((id) => !defs.has(id))
  assert.deepEqual(unknown, [], `gap register references unknown requirements: ${unknown.join(', ')}`)
  const gapTagged = [...defs.entries()].filter(([, tag]) => tag === 'gap').map(([id]) => id)
  const undocumented = gapTagged.filter((id) => !referenced.has(id))
  assert.deepEqual(undocumented, [], `gap-tagged requirements missing from gap register: ${undocumented.join(', ')}`)
})

const parseTokenBlock = (source, selector) => {
  const start = source.indexOf(selector)
  if (start < 0) return {}
  const open = source.indexOf('{', start)
  let depth = 0
  let end = open
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  const block = source.slice(open + 1, end)
  const map = {}
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) map[m[1]] = m[2].trim()
  return map
}
const hexLum = (hex) => {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}
const contrast = (a, b) => {
  const [l1, l2] = [hexLum(a), hexLum(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

test('core token pairs meet WCAG AA contrast in light and dark themes', () => {
  const source = read(join(ROOT, 'packages/ui/styles/tokens.css'))
  const light = parseTokenBlock(source, ':root')
  const dark = parseTokenBlock(source, '[data-theme="dark"]')
  for (const [theme, tokens] of [['light', light], ['dark', dark]]) {
    const pairs = [
      ['--color-text-primary', '--color-surface-0', 4.5],
      ['--color-text-primary', '--color-surface-1', 4.5],
      ['--color-text-primary', '--color-surface-2', 4.5],
      ['--color-text-muted', '--color-surface-0', 4.5],
      ['--color-text-muted', '--color-surface-1', 4.5],
      ['--color-accent-text', '--color-surface-0', 4.5],
      ['--color-danger-text', '--color-surface-0', 4.5],
      ['--color-text-inverse', '--color-accent-contrast', 4.5]
    ]
    for (const [fg, bg, min] of pairs) {
      const ratio = contrast(tokens[fg], tokens[bg])
      assert.ok(ratio >= min, `${theme}: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) is ${ratio.toFixed(2)}:1, needs ${min}:1`)
    }
  }
})

test('skeleton status labels are visually hidden while remaining available to assistive tech', () => {
  const base = read(join(ROOT, 'packages/ui/styles/base.css'))
  const srOnly = base.match(/\.c-sr-only\s*\{([^}]*)\}/)
  assert.ok(srOnly, 'base.css must provide the shared .c-sr-only utility')
  assert.match(srOnly[1], /position:\s*absolute;/)
  assert.match(srOnly[1], /width:\s*1px;/)
  assert.match(srOnly[1], /height:\s*1px;/)
  assert.match(srOnly[1], /overflow:\s*hidden;/)
  assert.match(srOnly[1], /clip-path:\s*inset\(50%\);/)
  assert.match(srOnly[1], /white-space:\s*nowrap;/)

  const chatList = read(join(ROOT, 'packages/app/src/extensions/chat/components/chat-room-list.html'))
  assert.match(chatList, /class="chat-rooms__loading-label c-sr-only"[\s\S]*\{\{ loadingLabel \}\}/)
  assert.doesNotMatch(chatList, /\.chat-rooms__loading-label\s*\{/)

  const thread = read(join(ROOT, 'packages/app/src/extensions/chat/components/chat-thread-view.html'))
  assert.match(thread, /status\.className = 'chat-thread__loading-status c-sr-only'/)
  assert.match(thread, /status\.textContent = i18n\.t\('chat\.decryptingMessages'\)/)
  assert.doesNotMatch(thread, /\.chat-thread__loading-status\s*\{/)

  const devices = read(join(ROOT, 'packages/app/src/extensions/settings/components/settings-devices-modal.html'))
  assert.match(devices, /class="c-meta \{\{ statusClass \}\}" role="status" aria-live="polite"/)
  assert.match(devices, /statusClass: \(\{ state \}\) => \(state\.loading \? 'c-sr-only' : ''\)/)

  const skeleton = read(join(ROOT, 'packages/ui/components/util-skeleton.html'))
  assert.match(skeleton, /class="skeleton-list__label c-sr-only">Loading…<\/span>/)
})

test('[hidden] is always removed from layout and accessibility tree', () => {
  const base = read(join(ROOT, 'packages/ui/styles/base.css'))
  assert.match(base, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/)
})

test('empty states render 48px icons through the 2xl icon size', () => {
  const icon = read(join(ROOT, 'packages/ui/components/ui-icon.html'))
  assert.match(icon, /'2xl':\s*'ui-icon--2xl'/, 'ui-icon must map 2xl to its size class')
  assert.match(icon, /\.ui-icon--2xl\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/)
  const empty = read(join(ROOT, 'packages/ui/components/util-empty-state.html'))
  assert.match(empty, /<ui-icon[\s\S]*?size="2xl"/)
})

test('ui-icon centers its glyph with flex alignment instead of inline vertical-align', () => {
  const icon = read(join(ROOT, 'packages/ui/components/ui-icon.html'))
  const host = icon.match(/:host\s*\{([^}]*)\}/)
  assert.ok(host, 'ui-icon must define :host styles')
  assert.match(host[1], /display:\s*inline-flex;/)
  assert.match(host[1], /align-items:\s*center;/)
  assert.match(host[1], /justify-content:\s*center;/)
  assert.match(host[1], /line-height:\s*0;/)
  assert.doesNotMatch(host[1], /vertical-align:/)
  assert.match(icon, /\.ui-icon\s*\{[^}]*display:\s*block;/)
})

test('empty-state variants use the shared icon contract and primitive', () => {
  const empty = read(join(ROOT, 'packages/ui/components/util-empty-state.html'))
  for (const fragment of [
    "selection: 'chat-round-line'",
    "'no-results': 'question-circle'",
    "error: 'danger-triangle'",
    "['empty', 'selection', 'no-results', 'error']"
  ]) {
    assert.ok(empty.includes(fragment), `util-empty-state is missing ${fragment}`)
  }
  const callsHistory = read(join(ROOT, 'packages/ui/components/calls-history.html'))
  assert.match(callsHistory, /<util-empty-state slot="empty" icon="phone"/)
  assert.ok(!callsHistory.includes('history-empty'), 'call history must use util-empty-state')
  const conversationList = read(join(ROOT, 'packages/ui/components/chat-conversation-list.html'))
  assert.ok(!conversationList.includes('conv-error__icon'), 'chat list error must use util-empty-state')
  assert.match(conversationList, /<util-empty-state[\s\S]*?variant="error"/)
  assert.match(conversationList, /icon="danger-triangle"/)
})

test('empty-state copy follows the collection, selection, and no-results contracts', async () => {
  const en = (await import('../src/locales/en.js')).default
  const collectionEmptyKeys = [
    'chatroomlist.heading.noChatsYet',
    'media.emptyHeading',
    'documents.emptyHeading',
    'links.emptyHeading',
    'calls.emptyHeading',
    'hangouts.emptyHeading',
    'admin.invites.emptyTitle',
    'admin.audit.emptyTitle'
  ]
  for (const key of collectionEmptyKeys) {
    assert.match(en[key], /^No .+ yet$/, `${key} should follow "No <items> yet"`)
  }
  for (const key of [
    'chatroomlist.heading.noResults',
    'media.noResultsHeading',
    'links.noResultsHeading'
  ]) {
    assert.match(en[key], /^No .+ match/, `${key} should follow "No <items> match ..."`)
  }
  for (const key of [
    'media.noSelectionBody',
    'document.noSelectionBody',
    'linkdetailview.body.selectASharedLinkToInspectItsPreview'
  ]) {
    assert.match(en[key], /^Select a /, `${key} should follow "Select a <item> to ..."`)
  }
  assert.ok(!en['documents.emptyBody'].startsWith('No '), 'documents empty body must not repeat the heading')
  assert.ok(!en['links.emptyBody'].startsWith('No '), 'links empty body must not repeat the heading')
})

test('list panes own collection states while detail panes stay blank or own selection and missing errors', () => {
  const panel = read(join(ROOT, 'packages/ui/components/ui-panel.html'))
  assert.match(panel, /state\.variant === 'blank'/)
  assert.match(panel, /state\.surface === 'detail' && \['selection', 'error'\]\.includes\(state\.variant\)/)
  assert.match(panel, /\['empty', 'selection', 'error', 'blank'\]\.includes\(state\.variant\)/)

  const chatDetail = read(join(ROOT, 'packages/app/src/extensions/chat/components/chat-detail-view.html'))
  assert.ok(!chatDetail.includes('noChatsYet'), 'chat detail must not duplicate the collection empty copy')
  assert.match(chatDetail, /missingConversationHeading/)

  const chatList = read(join(ROOT, 'packages/app/src/extensions/chat/components/chat-room-list.html'))
  assert.match(chatList, /state\.loaded && state\.isEmpty \? 'empty'/)
  assert.match(chatList, /hideSearch:.*!state\.loaded \|\| \(!state\.hasQuery && state\.roomCount < 10\)/)
  assert.match(chatList, /state\.roomCount = rooms\.length/)

  const mediaGrid = read(join(ROOT, 'packages/app/src/extensions/media/components/media-grid-view.html'))
  assert.match(mediaGrid, /state\.loaded && state\.itemCount === 0 \? 'empty'/)
  assert.match(mediaGrid, /hideToolbar:.*state\.totalCount === 0/)

  const mediaViewer = read(join(ROOT, 'packages/app/src/extensions/media/components/media-viewer-panel.html'))
  assert.match(mediaViewer, /collection-empty/)
  assert.match(mediaViewer, /notFoundHeading/)
  assert.match(mediaViewer, /backToMedia/)

  const linksDetail = read(join(ROOT, 'packages/app/src/extensions/links/components/link-detail-view.html'))
  assert.match(linksDetail, /links\.length > 0 \? 'selection' : 'blank'/)
  assert.match(linksDetail, /linkNotFound/)
  assert.match(linksDetail, /backToLinks/)
})

test('list pane header actions share a primary button with a contextual Solar icon', async () => {
  const expected = [
    ['packages/ui/components/chat-conversation-list.html', 'chat-round-add', 'newRoomLabel'],
    ['packages/ui/components/curation-documents.html', 'document-add', 'addLabel'],
    ['packages/app/src/extensions/calls/components/calls-history-view.html', 'phone-calling', 'newCallLabel'],
    ['packages/ui/components/session-list.html', 'headphones-round', 'createLabel']
  ]
  for (const [file, icon, label] of expected) {
    const source = read(join(ROOT, file))
    const button = source.match(/<button[^>]*class="[^"]*c-btn--primary[^"]*"[^>]*>[\s\S]*?<\/button>/)
    assert.ok(button, `${file} should render a primary header-action button`)
    assert.match(button[0], /class="[^"]*c-btn[^"]*c-btn--primary[^"]*c-btn--sm[^"]*"/, `${file} header action should use the shared primary small button`)
    assert.match(button[0], new RegExp(`<ui-icon[^>]*name="${icon}"[^>]*size="sm"`), `${file} should lead with the ${icon} icon at sm size`)
    assert.match(button[0], new RegExp(`\\{\\{ ${label} \\}\\}`), `${file} should keep a visible localized label`)
  }
  const en = (await import('../src/locales/en.js')).default
  assert.equal(en['chatroomlist.text.createRoom'], 'Create chat')
  assert.equal(en['chatroomcreate.text.title'], 'Create chat')
  assert.equal(en['chatroomcreate.text.createRoom'], 'Create chat')
  assert.equal(en['chatroomcreate.text.newRoom'], 'New chat')
  assert.equal(en['documents.add'], 'Add document')
  assert.equal(en['calls.newCall'], 'New call')
  for (const key of ['documents.add', 'calls.newCall']) {
    assert.ok(!en[key].startsWith('+'), `${key} should rely on the icon instead of a text plus`)
  }
})
