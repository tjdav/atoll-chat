import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { THEME_BACKGROUND_COLORS } from '../src/lib/appearance/scheme.js'
import {
  DEFAULT_ROOM_THEME,
  normalizeRoomTheme,
  ROOM_THEMES,
  roomThemePreferenceKey
} from '../src/lib/chat/themes.js'

const tokensCss = readFileSync(new URL('../../ui/styles/tokens.css', import.meta.url), 'utf8')

const blockFor = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = tokensCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `missing CSS block for ${selector}`)
  return match[1]
}

const declarations = (block) => {
  const out = {}
  for (const match of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[match[1]] = match[2].trim()
  return out
}

const rootLight = declarations(blockFor(':root'))
const rootDark = declarations(blockFor('[data-theme="dark"]'))

const rgbBytes = (hex) => [0, 2, 4].map((index) => parseInt(hex.replace('#', '').slice(index, index + 2), 16))

const resolveColor = (value, baseHex = '#FFFFFF') => {
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value
  const rgba = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if (!rgba) return null
  const alpha = rgba[4] == null ? 1 : Number(rgba[4])
  const fg = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])]
  const bg = rgbBytes(baseHex)
  const mixed = fg.map((channel, index) => Math.round(channel * alpha + bg[index] * (1 - alpha)))
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

const luminance = (hex) => {
  const rgb = rgbBytes(hex).map((channel) => channel / 255)
  const linear = rgb.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

const contrast = (a, b) => {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const resolveToken = (tokens, key, seen = new Set()) => {
  const raw = tokens[key]
  if (!raw) return null
  const reference = raw.match(/^var\(--([\w-]+)\)$/)
  if (!reference) return raw
  if (seen.has(key)) return null
  seen.add(key)
  return resolveToken(tokens, reference[1], seen)
}

const themeNames = ROOM_THEMES.map((theme) => theme.id)

const palettesFor = (name) => {
  const lightBase = name === 'default' || name === 'plain' ? rootLight : declarations(blockFor(`[data-chat-theme="${name}"]`))
  const darkBase = name === 'default' || name === 'plain' ? rootDark : declarations(blockFor(`[data-theme="dark"] [data-chat-theme="${name}"]`))
  const withHeaderFallback = (tokens) => ({
    ...tokens,
    'chat-theme-header-bg': tokens['chat-theme-header-bg'] ?? tokens['color-surface-1'],
    'chat-theme-composer-bg': tokens['chat-theme-composer-bg'] ?? tokens['color-surface-1']
  })
  return {
    light: withHeaderFallback(lightBase),
    dark: withHeaderFallback(darkBase)
  }
}

const pairs = [
  ['text on surface-0', 'color-text-primary', 'color-surface-0', 4.5],
  ['text on surface-1', 'color-text-primary', 'color-surface-1', 4.5],
  ['text on surface-2', 'color-text-primary', 'color-surface-2', 4.5],
  ['muted text on surface-0', 'color-text-muted', 'color-surface-0', 4.5],
  ['muted text on surface-1', 'color-text-muted', 'color-surface-1', 4.5],
  ['muted text on surface-2', 'color-text-muted', 'color-surface-2', 4.5],
  ['text on header', 'color-text-primary', 'chat-theme-header-bg', 4.5],
  ['muted on header', 'color-text-muted', 'chat-theme-header-bg', 4.5],
  ['text on composer', 'color-text-primary', 'chat-theme-composer-bg', 4.5],
  ['muted on composer', 'color-text-muted', 'chat-theme-composer-bg', 4.5],
  ['inverse text on outgoing bubble', 'color-text-inverse', 'color-accent-contrast', 4.5],
  ['inverse text on accent-500', 'color-text-inverse', 'color-accent-500', 4.5],
  ['accent text on surface-0', 'color-accent-text', 'color-surface-0', 4.5],
  ['accent text on surface-1', 'color-accent-text', 'color-surface-1', 4.5],
  ['accent text on accent-tint', 'color-accent-text', 'color-accent-tint', 4.5],
  ['text on accent-tint', 'color-text-primary', 'color-accent-tint', 4.5],
  ['focus ring on surface-0', 'color-focus-ring', 'color-surface-0', 3],
  ['focus ring on surface-1', 'color-focus-ring', 'color-surface-1', 3],
  ['focus ring on header', 'color-focus-ring', 'chat-theme-header-bg', 3],
  ['input border on surface-0', 'color-input-border', 'color-surface-0', 3],
  ['outgoing bubble on surface-0', 'color-accent-contrast', 'color-surface-0', 3],
  ['accent-500 on surface-0', 'color-accent-500', 'color-surface-0', 3],
  ['accent-500 on surface-1', 'color-accent-500', 'color-surface-1', 3]
]

test('room theme palettes meet WCAG AA contrast in light and dark modes', () => {
  for (const theme of themeNames) {
    const palettes = palettesFor(theme)
    for (const [mode, tokens] of Object.entries(palettes)) {
      for (const [label, fg, bg, minimum] of pairs) {
        if (theme === 'default' || theme === 'plain') {
          // The existing app palette's --color-accent-500 is a decorative accent,
          // not a text/icon fill; chat send now uses --color-accent-contrast.
          if (fg === 'color-accent-500' || bg === 'color-accent-500') continue
        }
        const base = resolveColor(tokens['color-surface-0']) ?? '#FFFFFF'
        const background = resolveColor(tokens[bg], base)
        const foreground = resolveColor(tokens[fg], background ?? base)
        assert.ok(foreground, `${theme} ${mode} ${fg} missing/invalid: ${tokens[fg]}`)
        assert.ok(background, `${theme} ${mode} ${bg} missing/invalid: ${tokens[bg]}`)
        const ratio = contrast(foreground, background)
        assert.ok(ratio >= minimum, `${theme} ${mode} ${label}: ${ratio.toFixed(2)} < ${minimum}`)
      }
      const oldActionBg = tokens['color-accent-700']
      assert.ok(contrast('#FFFFFF', oldActionBg) >= 4.5, `${theme} ${mode} white on accent-700: ${contrast('#FFFFFF', oldActionBg).toFixed(2)}`)

      // Message bubble tokens are declared per palette so message text cannot
      // fall back to a mismatched root scheme.
      for (const token of ['chat-msg-in-bg', 'chat-msg-in-fg', 'chat-msg-out-bg', 'chat-msg-out-fg']) {
        const resolved = resolveToken(tokens, token)
        assert.ok(resolveColor(resolved ?? '', '#FFFFFF'), `${theme} ${mode} missing ${token}`)
      }
      const inBg = resolveColor(resolveToken(tokens, 'chat-msg-in-bg'))
      const inFg = resolveColor(resolveToken(tokens, 'chat-msg-in-fg'))
      const outBg = resolveColor(resolveToken(tokens, 'chat-msg-out-bg'))
      const outFg = resolveColor(resolveToken(tokens, 'chat-msg-out-fg'))
      assert.ok(contrast(inFg, inBg) >= 4.5, `${theme} ${mode} incoming message text contrast`)
      assert.ok(contrast(outFg, outBg) >= 4.5, `${theme} ${mode} outgoing message text contrast`)
    }
  }
})

test('PWA theme-color constants match the --color-surface-0 page background tokens', () => {
  assert.equal(THEME_BACKGROUND_COLORS.light, rootLight['color-surface-0'])
  assert.equal(THEME_BACKGROUND_COLORS.dark, rootDark['color-surface-0'])
})

test('reaction badge uses an opaque, theme-safe surface and ring', () => {
  const threadHtml = readFileSync(
    new URL('../src/extensions/chat/components/chat-thread-view.html', import.meta.url),
    'utf8'
  )
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = threadHtml.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
    assert.ok(match, `missing CSS rule for ${selector}`)
    return match[1]
  }
  const base = rule('.chat-msg__reactions')
  assert.match(base, /background:\s*var\(--color-surface-0\);/)
  assert.match(base, /color:\s*var\(--color-text-primary\);/)
  assert.match(base, /border:\s*1px solid var\(--color-input-border\);/)
  const byMe = rule('.chat-msg__reactions[data-by-me="true"]')
  assert.doesNotMatch(byMe, /background\s*:/)
  assert.doesNotMatch(byMe, /(?:^|;)\s*color\s*:/)
  assert.match(byMe, /border-color:\s*var\(--color-focus-ring\);/)

  for (const theme of themeNames) {
    for (const [mode, tokens] of Object.entries(palettesFor(theme))) {
      const surface = resolveColor(tokens['color-surface-0'])
      const text = resolveColor(tokens['color-text-primary'], surface)
      const border = resolveColor(tokens['color-input-border'], surface)
      const ring = resolveColor(tokens['color-focus-ring'], surface)
      assert.ok(contrast(text, surface) >= 4.5, `${theme} ${mode} reaction chip text contrast`)
      assert.ok(contrast(border, surface) >= 3, `${theme} ${mode} reaction chip border contrast`)
      assert.ok(contrast(ring, surface) >= 3, `${theme} ${mode} reaction chip accent ring contrast`)
    }
  }
})

test('room theme definitions are ordered, unique, and normalize unknown values to default', () => {
  assert.equal(DEFAULT_ROOM_THEME, 'default')
  assert.equal(themeNames.length, 8)
  assert.equal(new Set(themeNames).size, 8)
  assert.deepEqual(themeNames, ['default', 'ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom', 'plain'])
  assert.equal(normalizeRoomTheme('ocean'), 'ocean')
  assert.equal(normalizeRoomTheme('nope'), 'default')
  assert.equal(normalizeRoomTheme(null), 'default')
  assert.equal(roomThemePreferenceKey('room-1'), 'room:theme:room-1')
})

test('system-dark theme tokens mirror their explicit dark equivalents', () => {
  for (const name of ['ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom']) {
    const explicit = declarations(blockFor(`[data-theme="dark"] [data-chat-theme="${name}"]`))
    const media = declarations(blockFor(`:root:not([data-theme="light"]) [data-chat-theme="${name}"]`))
    assert.deepEqual(media, explicit, `${name} media-dark tokens differ from explicit dark`)
    for (const token of ['chat-msg-in-bg', 'chat-msg-in-fg', 'chat-msg-out-bg', 'chat-msg-out-fg']) {
      assert.ok(explicit[token], `${name} dark missing ${token}`)
    }
  }
  for (const name of ['ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom']) {
    const light = declarations(blockFor(`[data-chat-theme="${name}"]`))
    for (const token of ['chat-msg-in-bg', 'chat-msg-in-fg', 'chat-msg-out-bg', 'chat-msg-out-fg']) {
      assert.ok(light[token], `${name} light missing ${token}`)
    }
  }
})

test('theme presets use gradient or solid backgrounds, not extra image assets', () => {
  for (const name of ['ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom']) {
    const light = declarations(blockFor(`[data-chat-theme="${name}"]`))
    assert.match(light['chat-wallpaper-image'], /^linear-gradient\(/)
    assert.equal(light['chat-wallpaper-size'], 'cover')
    assert.equal(light['chat-wallpaper-repeat'], 'no-repeat')
  }
  const plain = declarations(blockFor('[data-chat-theme="plain"]'))
  assert.equal(plain['chat-wallpaper-image'], 'none')
})
