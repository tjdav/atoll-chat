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

const resolveBackground = (tokens, token) => {
  const solid = resolveToken(tokens, token)
  if (solid) return solid
  const raw = tokens[token]
  const rgba = raw?.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/)
  if (!rgba) return null
  const base = resolveToken(tokens, '--color-surface-0')
  const alpha = Number(rgba[4])
  const channels = [rgba[1], rgba[2], rgba[3]].map(Number)
  const underneath = rgb(base)
  const mixed = channels.map((channel, index) => Math.round(channel * alpha + underneath[index] * (1 - alpha)))
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

test('duotone layers render at full opacity with distinct contrasting colours', () => {
  assert.equal(lightTokens['--solar-secondary-opacity'], '1')
  const pairs = [
    ['--color-icon-inactive', '--color-icon-duotone'],
    ['--color-icon-danger', '--color-icon-duotone-danger'],
    ['--color-icon-accent', '--color-icon-duotone-accent'],
    ['--color-icon-success', '--color-icon-duotone-success'],
    ['--color-icon-warning', '--color-icon-duotone-warning'],
    ['--color-icon-info', '--color-icon-duotone-info']
  ]
  for (const [theme, tokens] of [['light', lightTokens], ['dark', { ...lightTokens, ...darkTokens }]]) {
    for (const [primaryToken, secondaryToken] of pairs) {
      const primary = resolveToken(tokens, primaryToken)
      const secondary = resolveToken(tokens, secondaryToken)
      assert.ok(primary, `${theme}: ${primaryToken} must resolve`)
      assert.ok(secondary, `${theme}: ${secondaryToken} must resolve`)
      assert.notEqual(secondary, primary, `${theme}: ${primaryToken} and ${secondaryToken} must be contrasting colours`)
    }
    const defaultPrimary = resolveToken(tokens, '--color-icon-inactive')
    const defaultSecondary = resolveToken(tokens, '--color-icon-duotone')
    assert.ok(contrast(defaultPrimary, defaultSecondary) >= 3, `${theme}: default duotone layers must contrast with each other by at least 3:1`)
  }
})

test('primary and duotone icon tokens meet 3:1 on light and dark surfaces', () => {
  const themes = [
    ['light', lightTokens],
    ['dark', { ...lightTokens, ...darkTokens }]
  ]
  const iconTokens = [
    '--color-icon-inactive', '--color-icon-danger', '--color-icon-accent',
    '--color-icon-success', '--color-icon-warning', '--color-icon-info',
    '--color-icon-duotone', '--color-icon-duotone-danger', '--color-icon-duotone-accent',
    '--color-icon-duotone-success', '--color-icon-duotone-warning', '--color-icon-duotone-info'
  ]
  const surfaces = ['--color-surface-0', '--color-surface-1', '--color-surface-2', '--color-accent-tint']
  for (const [theme, tokens] of themes) {
    for (const iconToken of iconTokens) {
      const foreground = resolveToken(tokens, iconToken)
      assert.ok(foreground, `${theme}: ${iconToken} must resolve to a color`)
      for (const surfaceToken of surfaces) {
        const background = resolveBackground(tokens, surfaceToken)
        assert.ok(background, `${theme}: ${surfaceToken} must resolve to a color`)
        const ratio = contrast(foreground, background)
        assert.ok(ratio >= 3, `${theme}: ${iconToken} (${foreground}) on ${surfaceToken} (${background}) is ${ratio.toFixed(2)}:1, needs 3:1`)
      }
    }
  }
})

test('call and filled controls keep both duotone layers at 3:1', () => {
  const callBackgrounds = ['--color-call-bg', '--color-call-tile', '--color-call-raised']
  for (const secondaryToken of ['--color-call-duotone', '--color-call-duotone-danger', '--color-call-duotone-accent']) {
    const foreground = resolveToken(lightTokens, secondaryToken)
    assert.ok(foreground, `${secondaryToken} must resolve`)
    for (const backgroundToken of callBackgrounds) {
      const background = resolveToken(lightTokens, backgroundToken)
      const ratio = contrast(foreground, background)
      assert.ok(ratio >= 3, `call ${secondaryToken} (${foreground}) on ${backgroundToken} (${background}) is ${ratio.toFixed(2)}:1`)
    }
  }
  const onDarkFill = resolveToken(lightTokens, '--color-icon-duotone-on-dark-fill')
  for (const backgroundToken of ['--color-call-danger', '--color-accent-700']) {
    const background = resolveToken(lightTokens, backgroundToken)
    assert.ok(contrast(onDarkFill, background) >= 3, `on-dark-fill on ${backgroundToken} must meet 3:1`)
  }
  const onLightFill = resolveToken(lightTokens, '--color-icon-duotone-on-light-fill')
  assert.ok(contrast(onLightFill, resolveToken(lightTokens, '--color-call-focus-ring')) >= 3, 'on-light-fill on call focus ring must meet 3:1')

  const dark = { ...lightTokens, ...darkTokens }
  for (const [theme, tokens] of [['light', lightTokens], ['dark', dark]]) {
    const inverse = resolveToken(tokens, '--color-text-inverse')
    const accentFill = resolveToken(tokens, '--color-accent-contrast')
    const secondary = resolveToken(tokens, '--color-icon-duotone-on-fill')
    assert.ok(contrast(inverse, accentFill) >= 3, `${theme}: primary icon on accent fill must meet 3:1`)
    assert.ok(contrast(secondary, accentFill) >= 3, `${theme}: duotone secondary on accent fill must meet 3:1`)
    assert.notEqual(secondary, inverse, `${theme}: accent fill duotone layers must be distinct colours`)
  }
})

test('room themes keep inherited duotone pairs above 3:1 on their surfaces', () => {
  const themes = ['ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom']
  const surfaces = ['--color-surface-0', '--color-surface-1', '--color-surface-2', '--color-accent-tint']
  for (const theme of themes) {
    const light = { ...lightTokens, ...parseBlock(tokensCss, `[data-chat-theme="${theme}"]`) }
    const dark = {
      ...lightTokens,
      ...darkTokens,
      ...parseBlock(tokensCss, `[data-theme="dark"] [data-chat-theme="${theme}"]`)
    }
    for (const [mode, tokens] of [['light', light], ['dark', dark]]) {
      for (const iconToken of ['--color-icon-inactive', '--color-icon-duotone']) {
        const foreground = resolveToken(tokens, iconToken)
        assert.ok(foreground, `${theme} ${mode}: ${iconToken} must resolve`)
        for (const surfaceToken of surfaces) {
          const background = resolveBackground(tokens, surfaceToken)
          assert.ok(background, `${theme} ${mode}: ${surfaceToken} must resolve`)
          const ratio = contrast(foreground, background)
          assert.ok(ratio >= 3, `${theme} ${mode}: ${iconToken} (${foreground}) on ${surfaceToken} (${background}) is ${ratio.toFixed(2)}:1`)
        }
      }
    }
  }
})

test('system-dark and explicit dark palettes define matching icon tokens', () => {
  for (const token of [
    '--color-icon-inactive', '--color-icon-success', '--color-icon-warning', '--color-icon-info',
    '--color-icon-duotone', '--color-icon-duotone-danger', '--color-icon-duotone-accent',
    '--color-icon-duotone-success', '--color-icon-duotone-warning', '--color-icon-duotone-info',
    '--color-icon-duotone-on-fill'
  ]) {
    assert.equal(systemDarkTokens[token], darkTokens[token], `${token} differs between media dark and explicit dark`)
  }
  assert.equal(lightTokens['--color-icon-inactive'], '#111111')
  assert.equal(darkTokens['--color-icon-inactive'], '#FFFFFF')
})

test('ui-icon declares high-contrast primary and contrasting duotone tone tokens', () => {
  assert.match(baseCss, /(?:^|\n)ui-icon\s*\{\s*color:\s*var\(--color-icon-inactive\);\s*\}/)
  assert.match(baseCss, /button ui-icon[\s\S]*?\{\s*color:\s*inherit;\s*\}/)
  assert.match(iconHtml, /\.ui-icon\s*\{\s*--solar-secondary-color:\s*var\(--color-icon-duotone\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="danger"\]\s*\{\s*color:\s*var\(--color-icon-danger\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-danger\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="accent"\]\s*\{\s*color:\s*var\(--color-icon-accent\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-accent\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="success"\]\s*\{\s*color:\s*var\(--color-icon-success\);\s*--solar-secondary-color:\s*var\(--color-icon-duotone-success\);\s*\}/)
})
