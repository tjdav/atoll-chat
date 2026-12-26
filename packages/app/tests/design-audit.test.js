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
    // theme-color meta cannot read CSS custom properties; brand-icons.test.js checks it matches the manifest.
    const text = stripComments(read(file)).replace(/<meta name="theme-color" content="#[0-9a-fA-F]{6}">/g, '')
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

test('every canonical Solar icon has line-duotone and bold-duotone variants', async () => {
  const { SOLAR_ICONS, SOLAR_FILLED_ICONS, SOLAR_BOLD_ICONS } = await import('../src/lib/icons/solar-map.js')
  const names = Object.keys(SOLAR_ICONS)
  assert.deepEqual(Object.keys(SOLAR_FILLED_ICONS).sort(), [...names].sort())
  assert.equal(SOLAR_BOLD_ICONS, SOLAR_FILLED_ICONS)
  const { getIconModule } = await import('../src/lib/icons/index.js')
  for (const name of names) {
    assert.match(getIconModule(name), /-line-duotone/, `${name} default should be line-duotone`)
    assert.match(getIconModule(name, 'bold-duotone'), /-bold-duotone/, `${name} active should be bold-duotone`)
    assert.match(getIconModule(name, 'filled'), /-bold-duotone/, `${name} filled alias should be bold-duotone`)
  }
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

test('[hidden] is always removed from layout and accessibility tree', () => {
  const base = read(join(ROOT, 'packages/ui/styles/base.css'))
  assert.match(base, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/)
})
