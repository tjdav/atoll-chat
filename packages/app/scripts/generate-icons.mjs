import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const iconDir = join(appRoot, 'assets/icon')
const publicDir = join(appRoot, 'public')
const androidDir = join(iconDir, 'android')
const sourcePath = join(publicDir, 'atoll-logo.svg')

const logoSvg = await readFile(sourcePath, 'utf8')
const TILE_MARK_RATIO = 0.74
const MASKABLE_MARK_RATIO = 0.58
const ADAPTIVE_SAFE_RATIO = 0.50
const SPLASH_MARK_RATIO = 0.40
const OPAQUE_BACKGROUND = '#1A1A1A'

async function renderPng(svg, size) {
  return sharp(Buffer.from(svg))
    .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
    .png()
    .toBuffer()
}

function centered(markSize, canvasSize) {
  const offset = Math.round((canvasSize - markSize) / 2)
  return { left: offset, top: offset }
}

async function renderTile(size, markRatio = TILE_MARK_RATIO) {
  const markSize = Math.max(1, Math.round(size * markRatio))
  const mark = await renderPng(logoSvg, markSize)
  const { left, top } = centered(markSize, size)
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: OPAQUE_BACKGROUND
    }
  })
    .composite([{ input: mark, left, top }])
    .flatten({ background: OPAQUE_BACKGROUND })
    .removeAlpha()
    .png()
    .toBuffer()
}

async function renderCenteredMark(size, markRatio = 1) {
  const markSize = Math.max(1, Math.round(size * markRatio))
  if (markSize === size) return renderPng(logoSvg, size)
  const mark = await renderPng(logoSvg, markSize)
  const { left, top } = centered(markSize, size)
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    }
  })
    .composite([{ input: mark, left, top }])
    .png()
    .toBuffer()
}

function buildIco(frames) {
  const headerSize = 6
  const entrySize = 16
  const entries = []
  const payloads = []
  let offset = headerSize + frames.length * entrySize
  for (const { size, buffer } of frames) {
    const entry = Buffer.alloc(entrySize)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(buffer.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    payloads.push(buffer)
    offset += buffer.length
  }
  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)
  return Buffer.concat([header, ...entries, ...payloads])
}

async function renderNotificationBadge(size = 96) {
  const bodyTag = logoSvg.match(/<path\b[^>]*\bid="path4"[^>]*\/>/s)?.[0]
  const bodyD = bodyTag?.match(/\bd="([^"]+)"/)?.[1]
  const viewBox = logoSvg.match(/\bviewBox="([^"]+)"/)?.[1]
  if (!bodyD || !viewBox) throw new Error('Missing crab body path in logo source')
  const silhouette = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="${viewBox}"><g transform="matrix(0.92155857,0,0,0.92155857,52.62944,52.604138)"><g transform="translate(-470.15568,-465.11)"><path fill="#FFFFFF" d="${bodyD}"/></g></g></svg>`
  const rendered = await renderPng(silhouette, 256)
  const inset = Math.round(size * 0.04)
  const inner = size - inset * 2
  return sharp(rendered)
    .trim({ threshold: 1 })
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .extend({ top: inset, bottom: inset, left: inset, right: inset, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()
}

async function renderDesktopIcon(size = 1024) {
  const tile = await renderTile(size)
  const radius = Math.round(size * 224 / 1024)
  const mask = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="#FFFFFF"/></svg>`
  )).png().toBuffer()
  return sharp(tile)
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()
}

async function writePublicAssets() {
  await writeFile(join(publicDir, 'favicon-16x16.png'), await renderPng(logoSvg, 16))
  await writeFile(join(publicDir, 'favicon-32x32.png'), await renderPng(logoSvg, 32))
  const icoFrames = []
  for (const size of [16, 32, 48]) {
    icoFrames.push({ size, buffer: await renderPng(logoSvg, size) })
  }
  await writeFile(join(publicDir, 'favicon.ico'), buildIco(icoFrames))
  await writeFile(join(publicDir, 'apple-touch-icon.png'), await renderTile(180))
  await writeFile(join(publicDir, 'android-chrome-192x192.png'), await renderCenteredMark(192, TILE_MARK_RATIO))
  await writeFile(join(publicDir, 'android-chrome-512x512.png'), await renderCenteredMark(512, TILE_MARK_RATIO))
  await writeFile(join(publicDir, 'maskable-192x192.png'), await renderCenteredMark(192, MASKABLE_MARK_RATIO))
  await writeFile(join(publicDir, 'maskable-512x512.png'), await renderCenteredMark(512, MASKABLE_MARK_RATIO))
  await writeFile(join(publicDir, 'icon_512.png'), await renderTile(512))
  await writeFile(join(publicDir, 'icon_1024.png'), await renderTile(1024))
  await writeFile(join(publicDir, 'notification-badge.png'), await renderNotificationBadge(96))
}

async function writeAndroidAssets() {
  await rm(androidDir, { recursive: true, force: true })
  const buckets = [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432]
  ]
  for (const [density, legacySize, foregroundSize] of buckets) {
    const bucketDir = join(androidDir, `mipmap-${density}`)
    await mkdir(bucketDir, { recursive: true })
    await writeFile(join(bucketDir, 'ic_launcher.png'), await renderTile(legacySize))
    await writeFile(join(bucketDir, 'ic_launcher_round.png'), await renderCenteredMark(legacySize))
    await writeFile(
      join(bucketDir, 'ic_launcher_foreground.png'),
      await renderCenteredMark(foregroundSize, ADAPTIVE_SAFE_RATIO)
    )
  }

  const resDir = join(androidDir, 'res')
  await mkdir(join(resDir, 'drawable'), { recursive: true })
  await mkdir(join(resDir, 'drawable-xxxhdpi'), { recursive: true })
  await mkdir(join(resDir, 'values'), { recursive: true })
  await mkdir(join(resDir, 'values-night'), { recursive: true })
  await writeFile(join(resDir, 'drawable-xxxhdpi/atoll_splash_logo.png'), await renderCenteredMark(1152, SPLASH_MARK_RATIO))
  await writeFile(join(resDir, 'drawable/atoll_splash_legacy.xml'), `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/atoll_splash_background" />
    <item
        android:width="240dp"
        android:height="240dp"
        android:gravity="center"
        android:drawable="@drawable/atoll_splash_logo" />
</layer-list>
`)
  await writeFile(join(resDir, 'values/atoll_splash.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="atoll_splash_background">#FFFFFF</color>
</resources>
`)
  await writeFile(join(resDir, 'values-night/atoll_splash.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="atoll_splash_background">#1A1A1A</color>
</resources>
`)
}

async function writeTauriAssets() {
  const tempDir = await mkdtemp(join(tmpdir(), 'atoll-icon-'))
  try {
    const desktopPath = join(tempDir, 'icon-desktop-1024.png')
    await writeFile(desktopPath, await renderDesktopIcon(1024))
    const result = spawnSync('pnpm', ['exec', 'tauri', 'icon', desktopPath], {
      cwd: appRoot,
      stdio: 'inherit'
    })
    if (result.status !== 0) {
      throw new Error(`tauri icon failed with status ${result.status}`)
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

await writePublicAssets()
await writeAndroidAssets()
if (!process.argv.includes('--skip-tauri')) await writeTauriAssets()

console.log(`Generated Atoll brand icons from ${sourcePath}`)
