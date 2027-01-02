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

const composite = (foreground, background, alpha) => {
  const fg = rgb(foreground)
  const bg = rgb(background)
  const mixed = fg.map((channel, index) => Math.round(channel * alpha + bg[index] * (1 - alpha)))
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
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

test('Solar duotone secondary opacity is raised to 0.8', () => {
  assert.equal(lightTokens['--solar-secondary-opacity'], '0.8')
})

test('icon foreground tokens meet 3:1 for primary and duotone secondary layers in light and dark', () => {
  const themes = [
    ['light', lightTokens],
    ['dark', { ...lightTokens, ...darkTokens }]
  ]
  const iconTokens = ['--color-icon-inactive', '--color-icon-danger', '--color-icon-accent', '--color-icon-success', '--color-icon-warning', '--color-icon-info']
  const surfaces = ['--color-surface-0', '--color-surface-1', '--color-surface-2', '--color-accent-tint']
  const secondaryOpacity = Number(lightTokens['--solar-secondary-opacity'])
  for (const [theme, tokens] of themes) {
    for (const iconToken of iconTokens) {
      const foreground = resolveToken(tokens, iconToken)
      assert.ok(foreground, `${theme}: ${iconToken} must resolve to a color`)
      for (const surfaceToken of surfaces) {
        const background = resolveBackground(tokens, surfaceToken)
        assert.ok(background, `${theme}: ${surfaceToken} must resolve to a color`)
        const primary = contrast(foreground, background)
        assert.ok(primary >= 3, `${theme}: ${iconToken} (${foreground}) on ${surfaceToken} (${background}) is ${primary.toFixed(2)}:1, needs 3:1`)
        const secondary = contrast(composite(foreground, background, secondaryOpacity), background)
        assert.ok(secondary >= 3, `${theme}: ${iconToken} duotone secondary (opacity ${secondaryOpacity}) on ${surfaceToken} (${background}) is ${secondary.toFixed(2)}:1, needs 3:1`)
      }
    }
  }
})

test('call and accent fills keep icon contrast for primary and duotone secondary layers', () => {
  const secondaryOpacity = Number(lightTokens['--solar-secondary-opacity'])
  const callBackgrounds = ['--color-call-bg', '--color-call-tile', '--color-call-raised']
  const callForegrounds = ['--color-call-text', '--color-call-danger-text', '--color-call-focus-ring']
  for (const foregroundToken of callForegrounds) {
    const foreground = resolveToken(lightTokens, foregroundToken)
    assert.ok(foreground, `${foregroundToken} must resolve`)
    for (const backgroundToken of callBackgrounds) {
      const background = resolveToken(lightTokens, backgroundToken)
      const primary = contrast(foreground, background)
      assert.ok(primary >= 3, `call ${foregroundToken} on ${backgroundToken} is ${primary.toFixed(2)}:1`)
      const secondary = contrast(composite(foreground, background, secondaryOpacity), background)
      assert.ok(secondary >= 3, `call ${foregroundToken} secondary on ${backgroundToken} is ${secondary.toFixed(2)}:1`)
    }
  }
  const dark = { ...lightTokens, ...darkTokens }
  // Filled destructive call control and primary accent controls carry icons.
  const primaryCallDanger = contrast('#FFFFFF', resolveToken(lightTokens, '--color-call-danger'))
  assert.ok(primaryCallDanger >= 3, `call danger icon is ${primaryCallDanger.toFixed(2)}:1`)
  assert.ok(
    contrast(composite('#FFFFFF', resolveToken(lightTokens, '--color-call-danger'), secondaryOpacity), resolveToken(lightTokens, '--color-call-danger')) >= 3,
    'call danger duotone secondary must meet 3:1'
  )
  for (const [theme, tokens, foregroundToken, backgroundToken] of [
    ['light', lightTokens, '--color-text-inverse', '--color-accent-contrast'],
    ['dark', dark, '--color-text-inverse', '--color-accent-contrast']
  ]) {
    const foreground = resolveToken(tokens, foregroundToken)
    const background = resolveToken(tokens, backgroundToken)
    const primary = contrast(foreground, background)
    assert.ok(primary >= 3, `${theme}: icon on ${backgroundToken} is ${primary.toFixed(2)}:1`)
    const secondary = contrast(composite(foreground, background, secondaryOpacity), background)
    assert.ok(secondary >= 3, `${theme}: duotone secondary on ${backgroundToken} is ${secondary.toFixed(2)}:1`)
  }
})

test('system-dark and explicit dark palettes define matching icon tokens', () => {
  for (const token of ['--color-icon-inactive', '--color-icon-success', '--color-icon-warning', '--color-icon-info']) {
    assert.equal(systemDarkTokens[token], darkTokens[token], `${token} differs between media dark and explicit dark`)
  }
  assert.equal(lightTokens['--color-icon-inactive'], '#111111')
  assert.equal(darkTokens['--color-icon-inactive'], '#FFFFFF')
})

test('ui-icon declares an explicit high-contrast default and semantic tone tokens', () => {
  assert.match(baseCss, /(?:^|\n)ui-icon\s*\{\s*color:\s*var\(--color-icon-inactive\);\s*\}/)
  assert.match(baseCss, /button ui-icon[\s\S]*?\{\s*color:\s*inherit;\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="danger"\]\s*\{\s*color:\s*var\(--color-icon-danger\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="accent"\]\s*\{\s*color:\s*var\(--color-icon-accent\);\s*\}/)
  assert.match(iconHtml, /\.ui-icon\[data-tone="success"\]\s*\{\s*color:\s*var\(--color-icon-success\);\s*\}/)
})
