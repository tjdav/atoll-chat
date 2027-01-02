#!/usr/bin/env node
/**
 * Fetches the pinned GigaEdge Enhance Web SDK release archive, verifies its
 * checksum, and stages the browser-ready subset under
 * `public/vendor/gigaedge/<version>/`.
 *
 * The release is published as a GitHub Release zip containing an npm tarball.
 * Only the files required by the app are copied: the SDK's ESM modules,
 * workers, WASM binaries, `quality48` + `fast8` models, license and bundled
 * third-party notices. Maps and declarations are intentionally omitted.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = fileURLToPath(new URL('.', import.meta.url))
const appDir = join(scriptDir, '..')
if (process.env.FDROID_BUILD === '1') {
  throw new Error('F-Droid builds must build GigaEdge from source via build-gigaedge-from-source.mjs; release downloads are disabled')
}

export const GIGAEDGE_VERSION = '1.0.0'
export const GIGAEDGE_ZIP_URL = `https://github.com/salute-developers/giga-edge-enhance/releases/download/v${GIGAEDGE_VERSION}/gigaedge-enhance-web-sdk-v${GIGAEDGE_VERSION}.zip`
export const GIGAEDGE_ZIP_SHA256 = '400986ee0681f2bcf794f05cdda8af463a8224e8fc445b7cd8bf6c18f11c9e45'
export const GIGAEDGE_TGZ_NAME = `gigaedge-enhance-web-sdk-${GIGAEDGE_VERSION}.tgz`
export const GIGAEDGE_TGZ_SHA256 = '2dd58c2926c994c4d80f65f842f90b10fdd73af7913cb5ca3f7227887f88eca0'
export const GIGAEDGE_MODELS = Object.freeze(['quality48', 'fast8'])
export const GIGAEDGE_ASSET_ROOT = join(appDir, 'public', 'vendor', 'gigaedge', `v${GIGAEDGE_VERSION}`)

const cacheDir = join(appDir, 'node_modules', '.cache', 'gigaedge')
const cachedZip = join(cacheDir, `gigaedge-enhance-web-sdk-v${GIGAEDGE_VERSION}.zip`)
const cachedTgz = join(cacheDir, GIGAEDGE_TGZ_NAME)
const extractedDir = join(cacheDir, `package-${GIGAEDGE_VERSION}`)

function sha256File (path) {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function assertChecksum (path, expected, label) {
  const actual = sha256File(path)
  if (actual !== expected) {
    throw new Error(`${label} checksum mismatch: expected ${expected}, got ${actual}`)
  }
}

function run (command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const stderr = result.stderr ? result.stderr.toString() : ''
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}: ${stderr.trim()}`)
  }
  return result.stdout
}

async function ensureArchive ({ fetchImpl = globalThis.fetch } = {}) {
  mkdirSync(cacheDir, { recursive: true })
  const zipOverride = process.env.GIGAEDGE_SDK_ZIP
  if (zipOverride && existsSync(zipOverride)) {
    assertChecksum(zipOverride, GIGAEDGE_ZIP_SHA256, 'GigaEdge SDK zip override')
    writeFileSync(cachedZip, readFileSync(zipOverride))
  }
  if (!existsSync(cachedZip) || sha256File(cachedZip) !== GIGAEDGE_ZIP_SHA256) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable to download the GigaEdge SDK')
    const response = await fetchImpl(GIGAEDGE_ZIP_URL, { redirect: 'follow' })
    if (!response?.ok) {
      throw new Error(`Failed to download GigaEdge SDK (${response?.status ?? 'no status'}) from ${GIGAEDGE_ZIP_URL}`)
    }
    rmSync(cachedZip, { force: true })
    writeFileSync(cachedZip, Buffer.from(await response.arrayBuffer()))
    assertChecksum(cachedZip, GIGAEDGE_ZIP_SHA256, 'GigaEdge SDK zip')
  }
  if (!existsSync(cachedTgz) || sha256File(cachedTgz) !== GIGAEDGE_TGZ_SHA256) {
    const bytes = run('unzip', ['-p', cachedZip, GIGAEDGE_TGZ_NAME])
    rmSync(cachedTgz, { force: true })
    writeFileSync(cachedTgz, bytes)
    assertChecksum(cachedTgz, GIGAEDGE_TGZ_SHA256, 'GigaEdge SDK tarball')
  }
  if (!existsSync(join(extractedDir, 'package', 'package.json'))) {
    rmSync(extractedDir, { recursive: true, force: true })
    mkdirSync(extractedDir, { recursive: true })
    run('tar', ['-xzf', cachedTgz, '-C', extractedDir, 'package'])
  }
}

function rewriteImports (source, filePath) {
  let output = source
  // Browser ESM requires explicit extensions for relative imports.
  output = output.replace(
    /(from\s+['"])(\.[^'"]+)(['"])/g,
    (match, prefix, specifier, suffix) => {
      if (/\.(?:m?js|json|wasm)$/i.test(specifier) || specifier.endsWith('/')) return match
      return `${prefix}${specifier}.js${suffix}`
    }
  )
  output = output.replace(
    /(import\s*\(\s*['"])(\.[^'"]+)(['"]\s*\))/g,
    (match, prefix, specifier, suffix) => {
      if (/\.(?:m?js|json|wasm)$/i.test(specifier) || specifier.endsWith('/')) return match
      return `${prefix}${specifier}.js${suffix}`
    }
  )
  if (filePath.endsWith('/dist/audioNode.js')) {
    output = output.replace(
      /from\s+['"]serialize-error['"]/,
      "from './vendor/serialize-error/index.js'"
    )
  }
  return output
}

function copyWithImportRewrite (sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true })
  for (const entry of readdirSync(sourceDir)) {
    const sourcePath = join(sourceDir, entry)
    const targetPath = join(targetDir, entry)
    const stat = statSync(sourcePath)
    if (stat.isDirectory()) {
      // The third-party notice tree is copied verbatim below.
      if (entry === 'third-party-notices') continue
      copyWithImportRewrite(sourcePath, targetPath)
    } else if (entry.endsWith('.js') && !entry.endsWith('.min.js')) {
      const source = readFileSync(sourcePath, 'utf8')
      writeFileSync(targetPath, rewriteImports(source, sourcePath))
    }
  }
}

function copyWorkers (sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true })
  for (const entry of readdirSync(sourceDir)) {
    if (!entry.endsWith('.min.js')) continue
    cpSync(join(sourceDir, entry), join(targetDir, entry))
  }
}

function copySerializeError (targetDir) {
  // serialize-error 12.0.0 is the dependency required by the SDK. Its two ESM
  // files are standalone (type-fest is types only).
  const candidates = [
    join(appDir, 'node_modules', 'serialize-error'),
    join(appDir, 'node_modules', '.pnpm', 'serialize-error@12.0.0', 'node_modules', 'serialize-error')
  ]
  const sourceDir = candidates.find((candidate) => existsSync(join(candidate, 'index.js')))
  if (!sourceDir) {
    throw new Error('serialize-error@12.0.0 is required to stage the GigaEdge SDK (run pnpm install)')
  }
  mkdirSync(targetDir, { recursive: true })
  for (const name of ['index.js', 'error-constructors.js', 'license']) {
    const source = join(sourceDir, name)
    if (existsSync(source)) cpSync(source, join(targetDir, name === 'license' ? 'LICENSE' : name))
  }
}

export async function syncGigaEdgeAssets ({
  outputDir = GIGAEDGE_ASSET_ROOT,
  fetchImpl = globalThis.fetch,
  quiet = false
} = {}) {
  await ensureArchive({ fetchImpl })
  const packageRoot = join(extractedDir, 'package')
  const targetPackage = join(outputDir, 'package')

  rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(targetPackage, { recursive: true })

  cpSync(join(packageRoot, 'LICENSE'), join(outputDir, 'LICENSE'))
  cpSync(join(packageRoot, 'README.md'), join(outputDir, 'README.md'))

  copyWithImportRewrite(join(packageRoot, 'dist'), join(targetPackage, 'dist'))
  copyWorkers(join(packageRoot, 'dist', 'workers'), join(targetPackage, 'dist', 'workers'))
  cpSync(
    join(packageRoot, 'dist', 'third-party-notices'),
    join(targetPackage, 'dist', 'third-party-notices'),
    { recursive: true }
  )
  copySerializeError(join(targetPackage, 'dist', 'vendor', 'serialize-error'))

  mkdirSync(join(targetPackage, 'generated', 'wasm'), { recursive: true })
  for (const name of ['gigaedge-enhance.wasm', 'gigaedge-enhance.dsp.wasm']) {
    cpSync(
      join(packageRoot, 'generated', 'wasm', name),
      join(targetPackage, 'generated', 'wasm', name)
    )
  }
  mkdirSync(join(targetPackage, 'models'), { recursive: true })
  for (const model of GIGAEDGE_MODELS) {
    cpSync(
      join(packageRoot, 'models', `${model}.enhance`),
      join(targetPackage, 'models', `${model}.enhance`)
    )
  }

  writeFileSync(join(outputDir, 'SOURCE.txt'), [
    `GigaEdge Enhance Web SDK ${GIGAEDGE_VERSION}`,
    `Release: ${GIGAEDGE_ZIP_URL}`,
    `Release zip SHA-256: ${GIGAEDGE_ZIP_SHA256}`,
    `Tarball SHA-256: ${GIGAEDGE_TGZ_SHA256}`,
    `Models staged: ${GIGAEDGE_MODELS.join(', ')}`,
    ''
  ].join('\n'))

  const manifestFiles = []
  const walk = (dir, relative = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) walk(fullPath, childRelative)
      else if (/\.(?:js|wasm|enhance)$/i.test(entry.name)) manifestFiles.push(childRelative)
    }
  }
  walk(targetPackage)
  const assetBase = `/vendor/gigaedge/v${GIGAEDGE_VERSION}`
  const manifest = {
    version: GIGAEDGE_VERSION,
    urls: manifestFiles
      .sort()
      .map((relative) => `${assetBase}/package/${relative}`)
  }
  writeFileSync(join(outputDir, 'preload-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  if (!quiet) {
    console.log(`Staged GigaEdge Enhance Web SDK v${GIGAEDGE_VERSION} at ${outputDir}`)
  }
  return { outputDir, version: GIGAEDGE_VERSION, models: GIGAEDGE_MODELS }
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  await syncGigaEdgeAssets()
}
