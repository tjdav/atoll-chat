import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

import { THEME_BACKGROUND_COLORS } from '../src/lib/appearance/scheme.js'

const root = new URL('../', import.meta.url)
const path = (relative) => fileURLToPath(new URL(relative, root))
const text = (path) => readFileSync(new URL(path, root), 'utf8')
const iconUrl = (name) => new URL(`public/${name}`, root)

test('brand logo is self-contained and renders in light and dark themes without colour switching', () => {
  const source = text('public/atoll-logo.svg')
  assert.match(source, /viewBox="0 0 1447\.4897 1445\.9676"/)
  for (const colour of ['#297370', '#4dd0c4', '#1a1a1a', '#f04848', '#ff9085', '#f9f9f9']) {
    assert.ok(source.includes(colour), colour)
  }
  assert.equal(source.includes('prefers-color-scheme'), false)
  assert.equal(source.includes('var(--'), false)
})

test('public favicons and app icons are generated with the expected shapes', async () => {
  for (const name of ['atoll-logo.svg', 'favicon.ico', 'favicon-16x16.png', 'favicon-32x32.png',
    'apple-touch-icon.png', 'android-chrome-192x192.png', 'android-chrome-512x512.png',
    'maskable-192x192.png', 'maskable-512x512.png', 'icon_512.png', 'icon_1024.png',
    'notification-badge.png']) {
    assert.ok(existsSync(iconUrl(name)), name)
  }
  assert.equal(existsSync(iconUrl('atoll-icon.svg')), false)

  const svg = text('public/atoll-logo.svg')
  assert.ok(svg.includes('#297370'))
  assert.ok(svg.includes('#4dd0c4'))
  assert.ok(svg.includes('#f04848'))

  const ico = readFileSync(iconUrl('favicon.ico'))
  assert.equal(ico.readUInt16LE(0), 0)
  assert.equal(ico.readUInt16LE(2), 1)
  assert.equal(ico.readUInt16LE(4), 3)

  const expected = [
    ['favicon-16x16.png', 16, true],
    ['favicon-32x32.png', 32, true],
    ['apple-touch-icon.png', 180, false],
    ['android-chrome-192x192.png', 192, true],
    ['android-chrome-512x512.png', 512, true],
    ['maskable-192x192.png', 192, true],
    ['maskable-512x512.png', 512, true],
    ['icon_512.png', 512, false],
    ['icon_1024.png', 1024, false],
    ['notification-badge.png', 96, true]
  ]
  for (const [name, size, hasAlpha] of expected) {
    const metadata = await sharp(path(`public/${name}`)).metadata()
    assert.equal(metadata.width, size, name)
    assert.equal(metadata.height, size, name)
    assert.equal(metadata.hasAlpha, hasAlpha, name)
  }

  for (const name of [
    'android-chrome-192x192.png',
    'android-chrome-512x512.png',
    'maskable-192x192.png',
    'maskable-512x512.png'
  ]) {
    const { data, info } = await sharp(path(`public/${name}`)).raw().toBuffer({ resolveWithObject: true })
    const alphaAt = (x, y) => data[(y * info.width + x) * info.channels + 3]
    for (const [x, y] of [
      [0, 0],
      [info.width - 1, 0],
      [0, info.height - 1],
      [info.width - 1, info.height - 1]
    ]) {
      assert.equal(alphaAt(x, y), 0, `${name} corner (${x},${y}) should be transparent`)
    }
    let visible = 0
    for (let index = 3; index < data.length; index += info.channels) {
      if (data[index] > 10) visible += 1
    }
    assert.ok(visible > 0, `${name} should contain a visible logo mark`)
  }
})

test('web manifest declares brand names, colours and resolvable icons', () => {
  const manifest = JSON.parse(text('public/site.webmanifest'))
  assert.equal(manifest.name, 'Atoll Chat')
  assert.equal(manifest.short_name, 'Atoll')
  assert.equal(manifest.theme_color, THEME_BACKGROUND_COLORS.light)
  assert.equal(manifest.background_color, '#297370')
  const purposes = new Set(manifest.icons.map((icon) => icon.purpose))
  assert.ok(purposes.has('any'))
  assert.ok(purposes.has('maskable'))
  for (const icon of manifest.icons) {
    assert.ok(existsSync(iconUrl(icon.src.replace(/^\//, ''))), icon.src)
  }
})

test('every app page declares favicon, Apple icon, manifest and theme colour', async () => {
  const pages = (await readdir(new URL('src/pages/', root))).filter((file) => file.endsWith('.html'))
  const manifest = JSON.parse(text('public/site.webmanifest'))
  assert.equal(pages.length, 8)
  for (const page of pages) {
    const html = text(`src/pages/${page}`)
    for (const marker of [
      'href="/favicon.ico"',
      'href="/atoll-logo.svg"',
      'href="/apple-touch-icon.png"',
      'href="/site.webmanifest"',
      `name="theme-color" media="(prefers-color-scheme: light)" content="${THEME_BACKGROUND_COLORS.light}"`,
      `name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_BACKGROUND_COLORS.dark}"`
    ]) {
      assert.ok(html.includes(marker), `${page}: ${marker}`)
    }
  }
})

test('auth surfaces use the 96px brand mark above the wordmark and retire the old logo', () => {
  const components = [
    '../ui/components/auth-login.html',
    '../ui/components/auth-register.html',
    '../ui/components/auth-recover.html',
    '../ui/components/auth-account-state.html',
    'src/components/auth/app-auth-login.html',
    'src/components/auth/app-auth-register.html',
    'src/components/auth/app-auth-recover.html',
    'src/components/auth/app-auth-account-state.html',
    'src/components/auth/app-link-device.html'
  ]
  for (const path of components) {
    const html = text(path)
    assert.ok(html.includes('src="/atoll-logo.svg"'), path)
    assert.ok(html.includes('width="96"'), path)
    assert.ok(html.includes('height="96"'), path)
    assert.equal(html.includes('/logo.svg'), false, path)
  }
  for (const path of [
    '../ui/components/auth-login.html',
    '../ui/components/auth-register.html',
    '../ui/components/auth-recover.html',
    '../ui/components/auth-account-state.html',
    'src/components/auth/app-link-device.html'
  ]) {
    const html = text(path)
    assert.ok(html.includes('class="auth-wordmark"'), path)
    assert.ok(html.includes('src="/atoll-logo-text.svg"'), path)
  }
  const base = text('../ui/styles/base.css')
  assert.match(base, /\.auth-logo\s*\{\s*width:\s*96px/)
  assert.match(base, /\.auth-wordmark\s*\{[^}]*height:\s*24px/)
  const wordmark = text('public/atoll-logo-text.svg')
  assert.ok(wordmark.includes('atoll-wordmark__base'))
  assert.ok(wordmark.includes('atoll-wordmark__accent'))
  assert.ok(wordmark.includes('prefers-color-scheme: dark'))
  assert.equal(existsSync(iconUrl('logo.svg')), false)
  assert.ok(existsSync(new URL('../design/public/atoll-logo.svg', root)))
  assert.equal(readFileSync(new URL('../design/public/atoll-logo.svg', root), 'utf8'),
    readFileSync(iconUrl('atoll-logo.svg'), 'utf8'))
  assert.equal(readFileSync(new URL('../design/public/atoll-logo-text.svg', root), 'utf8'),
    readFileSync(iconUrl('atoll-logo-text.svg'), 'utf8'))
  assert.ok(text('public/sw.js').includes("'/notification-badge.png'"))
})

test('Android density assets and adaptive foregrounds are generated', async () => {
  const buckets = [['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432]]
  for (const [density, iconSize, foregroundSize] of buckets) {
    const dir = `assets/icon/android/mipmap-${density}`
    const launcher = await sharp(path(`${dir}/ic_launcher.png`)).metadata()
    const round = await sharp(path(`${dir}/ic_launcher_round.png`)).metadata()
    const foreground = await sharp(path(`${dir}/ic_launcher_foreground.png`)).metadata()
    assert.equal(launcher.width, iconSize, `${density} launcher`)
    assert.equal(launcher.hasAlpha, false, `${density} launcher`)
    assert.equal(round.width, iconSize, `${density} round`)
    assert.equal(round.hasAlpha, true, `${density} round`)
    assert.equal(foreground.width, foregroundSize, `${density} foreground`)
    assert.equal(foreground.height, foregroundSize, `${density} foreground`)
    assert.equal(foreground.hasAlpha, true, `${density} foreground`)
  }
  const splash = await sharp(path('assets/icon/android/res/drawable-xxxhdpi/atoll_splash_logo.png')).metadata()
  assert.equal(splash.width, 1152)
  assert.equal(splash.height, 1152)
  assert.equal(splash.hasAlpha, true)
  const radialMax = async (relativePath) => {
    const { data, info } = await sharp(path(relativePath)).raw().toBuffer({ resolveWithObject: true })
    const cx = info.width / 2
    const cy = info.height / 2
    let max = 0
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (data[(y * info.width + x) * info.channels + 3] > 10) {
          max = Math.max(max, Math.hypot(x + 0.5 - cx, y + 0.5 - cy))
        }
      }
    }
    return max
  }
  const foregroundMax = await radialMax('assets/icon/android/mipmap-xxxhdpi/ic_launcher_foreground.png')
  assert.ok(foregroundMax <= 432 * (72 / 108) / 2, `adaptive foreground exceeds mask radius: ${foregroundMax}`)
  const splashMax = await radialMax('assets/icon/android/res/drawable-xxxhdpi/atoll_splash_logo.png')
  assert.ok(splashMax <= 1152 * (160 / 288) / 2, `splash logo exceeds mask radius: ${splashMax}`)
  assert.ok(text('assets/icon/android/res/values/atoll_splash.xml').includes('#FFFFFF'))
  assert.ok(text('assets/icon/android/res/values-night/atoll_splash.xml').includes('#1A1A1A'))
  const legacySplash = text('assets/icon/android/res/drawable/atoll_splash_legacy.xml')
  assert.ok(legacySplash.includes('@color/atoll_splash_background'))
  assert.ok(legacySplash.includes('@drawable/atoll_splash_logo'))
  const trapeze = text('trapeze.yml')
  assert.ok(trapeze.includes('assets/icon/android/mipmap-xxxhdpi/ic_launcher.png'))
  assert.ok(trapeze.includes('assets/icon/android/mipmap-mdpi/ic_launcher_foreground.png'))
  assert.ok(trapeze.includes('ic_launcher_background'))
  assert.ok(trapeze.includes('<color name="ic_launcher_background">#1A1A1A</color>'))
  assert.ok(trapeze.includes('../native/android/styles.xml'))
  for (const relativePath of [
    'assets/icon/android/mipmap-xxxhdpi/ic_launcher.png',
    'public/icon_1024.png'
  ]) {
    const { data, info } = await sharp(path(relativePath)).raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([...data.slice(0, 3)], [26, 26, 26], `${relativePath} should have a #1A1A1A background`)
    assert.equal(info.channels >= 3, true)
  }
  const styles = text('native/android/styles.xml')
  assert.ok(styles.includes('windowSplashScreenBackground">@color/atoll_splash_background'))
  assert.ok(styles.includes('windowSplashScreenAnimatedIcon">@drawable/atoll_splash_logo'))
  assert.ok(styles.includes('postSplashScreenTheme">@style/AppTheme.NoActionBar'))
  assert.ok(styles.includes('@drawable/atoll_splash_legacy'))
})
