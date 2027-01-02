import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const ROOT = new URL('../../../', import.meta.url)
const tokensCss = readFileSync(new URL('packages/ui/styles/tokens.css', ROOT), 'utf8')
const baseCss = readFileSync(new URL('packages/ui/styles/base.css', ROOT), 'utf8')
const iconHtml = readFileSync(new URL('packages/ui/components/ui-icon.html', ROOT), 'utf8')

const parseBlock = (source, selector) => {
  const start = source.indexOf(selector)
  assert.ok(start >= 0, `missing CSS block for ${selector}`)
  const open = source.indexOf('{', start)
  let depth = 0
  let end = open
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) { end = index; break }
    }
  }
  const tokens = {}
  for (const match of source.slice(open + 1, end).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]] = match[2].trim()
  }
  return tokens
}

const lightTokens = parseBlock(tokensCss, ':root')
const darkTokens = parseBlock(tokensCss, '[data-theme="dark"]')
const systemDarkTokens = parseBlock(tokensCss, ':root:not([data-theme="light"])')
const universalMarkers = tokensCss.lastIndexOf('/* Icon duotone tokens derive from the active palette')
assert.ok(universalMarkers >= 0, 'missing universal icon token block')
const iconTokenBlock = tokensCss.slice(universalMarkers)
const universalTokens = parseBlock(iconTokenBlock, ':root,')

const rgb = (hex) => {
  const full = hex.replace('#', '')
  const expanded = full.length === 3 ? full.split('').map((char) => char + char).join('') : full
  return [0, 2, 4].map((index) => parseInt(expanded.slice(index, index + 2), 16))
}

const luminance = ([r, g, b]) => {
  const linear = (channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

const contrast = (foreground, background) => {
  const [first, second] = [luminance(rgb(foreground)), luminance(rgb(background))].sort((a, b) => b - a)
  return (first + 0.05) / (second + 0.05)
}

const resolveToken = (tokens, token, seen = new Set()) => {
  const raw = tokens[token]
  if (!raw) return null
  if (/^#[0-9a-fA-F]{3,8}$/.test(raw)) return raw
  const reference = raw.match(/^var\((--[a-z0-9-]+)\)$/)
  if (!reference || seen.has(token)) return null
  seen.add(token)
  return resolveToken(tokens, reference[1], seen)
}

test('duotone secondary layers render at full opacity from theme-derived formulas', () => {
  assert.equal(lightTokens['--solar-secondary-opacity'], '1')
  const expected = [
    /--color-icon-inactive:\s*var\(--color-text-primary\)/,
    /--color-icon-duotone:\s*color-mix\(in srgb,\s*var\(--color-accent-text\) 88%,\s*var\(--color-surface-0\)\)/,
    /--color-icon-duotone-danger:\s*var\(--color-icon-duotone-danger-value\)/,
    /--color-icon-duotone-accent:\s*var\(--color-icon-duotone-accent-value\)/,
    /--color-icon-duotone-on-fill:\s*color-mix\(in srgb,\s*var\(--color-text-inverse\) 64%,\s*var\(--color-accent-text\)\)/,
    /--color-icon-duotone-on-dark-fill:\s*color-mix\(in srgb,\s*var\(--color-call-text\) 60%,\s*var\(--color-accent-700\)\)/,
    /--color-icon-duotone-on-light-fill:\s*color-mix\(in srgb,\s*var\(--color-call-bg\) 50%,\s*var\(--color-call-focus-ring\)\)/,
    /--color-icon-duotone-on-danger-fill:\s*color-mix\(in srgb,\s*var\(--color-danger\) 25%,\s*var\(--color-call-bg\)\)/,
    /--color-icon-duotone-on-success-fill:\s*color-mix\(in srgb,\s*var\(--color-call-bg\) 60%,\s*var\(--color-success\)\)/,
    /--color-icon-duotone-on-warning-fill:\s*color-mix\(in srgb,\s*var\(--color-call-bg\) 60%,\s*var\(--color-warning\)\)/,
    /--color-icon-duotone-on-info-fill:\s*color-mix\(in srgb,\s*var\(--color-call-bg\) 60%,\s*var\(--color-info\)\)/,
    /--color-icon-duotone-on-wallpaper:\s*var\(--color-icon-duotone-on-wallpaper-value,\s*color-mix\(in srgb,\s*var\(--color-accent-text\) 40%,\s*var\(--color-text-primary\)\)\)/
  ]
  for (const pattern of expected) assert.match(iconTokenBlock, pattern)
})

test('semantic icon tokens meet 3:1 contrast and remain distinct in light and dark themes', () => {
  const themes = [
    ['light', { ...lightTokens, ...universalTokens }],
    ['dark', { ...lightTokens, ...darkTokens, ...universalTokens }]
  ]
  const surfaces = ['--color-surface-0', '--color-surface-1', '--color-surface-2', '--color-surface-3']
  const tokenPairs = [
    ['--color-icon-danger', '--color-icon-duotone-danger'],
    ['--color-icon-success', '--color-icon-duotone-success'],
    ['--color-icon-warning', '--color-icon-duotone-warning'],
    ['--color-icon-info', '--color-icon-duotone-info']
  ]
  for (const [theme, tokens] of themes) {
    for (const [primaryToken, secondaryToken] of tokenPairs) {
      const primary = resolveToken(tokens, primaryToken)
      const secondary = resolveToken(tokens, secondaryToken)
      assert.ok(primary, `${theme}: ${primaryToken} must resolve`)
      assert.ok(secondary, `${theme}: ${secondaryToken} must resolve`)
      assert.notEqual(primary.toLowerCase(), secondary.toLowerCase(), `${theme}: ${primaryToken} and ${secondaryToken} must be distinct`)
      for (const surfaceToken of surfaces) {
        const background = resolveToken(tokens, surfaceToken)
        assert.ok(contrast(primary, background) >= 3, `${theme}: ${primaryToken} on ${surfaceToken} must meet 3:1`)
        assert.ok(contrast(secondary, background) >= 3, `${theme}: ${secondaryToken} on ${surfaceToken} must meet 3:1`)
      }
    }
    const accent = resolveToken(tokens, '--color-icon-accent')
    assert.ok(accent, `${theme}: accent icon token must resolve`)
    for (const surfaceToken of surfaces) {
      assert.ok(contrast(accent, resolveToken(tokens, surfaceToken)) >= 3, `${theme}: accent icon on ${surfaceToken} must meet 3:1`)
    }
  }
})

test('always-dark call icon tokens meet 3:1 across call surfaces', () => {
  const callSurfaces = ['--color-call-bg', '--color-call-tile', '--color-call-raised']
  for (const token of ['--color-call-duotone', '--color-call-duotone-danger', '--color-call-duotone-accent']) {
    const foreground = resolveToken(lightTokens, token)
    assert.ok(foreground, `${token} must resolve`)
    for (const surfaceToken of callSurfaces) {
      const background = resolveToken(lightTokens, surfaceToken)
      assert.ok(contrast(foreground, background) >= 3, `${token} on ${surfaceToken} must meet 3:1`)
    }
  }
  assert.ok(contrast(resolveToken(lightTokens, '--color-call-danger-text'), resolveToken(lightTokens, '--color-call-bg')) >= 3)
  assert.match(lightTokens['--color-call-duotone-on-danger'], /^color-mix\(in srgb/)
})

test('system-dark and explicit dark palettes define matching icon tokens', () => {
  for (const token of [
    '--color-icon-success', '--color-icon-warning', '--color-icon-info',
    '--color-icon-duotone-danger-value', '--color-icon-duotone-success',
    '--color-icon-duotone-warning', '--color-icon-duotone-info'
  ]) {
    assert.equal(systemDarkTokens[token], darkTokens[token], `${token} differs between media dark and explicit dark`)
  }
})

test('ui-icon declares high-contrast primary and contrasting duotone tone tokens', () => {
  assert.match(baseCss, /(?:^|\n)ui-icon\s*\{\s*color:\s*var\(--color-icon-inactive\);\s*\}/)
  assert.match(baseCss, /button ui-icon[\s\S]*?\{\s*color:\s*inherit;\s*\}/)
  assert.match(iconHtml, /\.ui-icon\s*\{\s*--solar-secondary-color:\s*var\(--color-icon-duotone\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="danger"\]\s*\{\s*color:\s*var\(--color-icon-danger\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-danger\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="accent"\]\s*\{\s*color:\s*var\(--color-icon-accent\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-accent\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="success"\]\s*\{\s*color:\s*var\(--color-icon-success\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-success\);\s*\}/)
})
