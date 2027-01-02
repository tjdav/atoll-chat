#!/usr/bin/env node
/**
 * Verifies that a GigaEdge source mirror is self-contained and F-Droid safe:
 * no LFS pointers, no oversized GitHub blobs, upstream source present, vendored
 * dependency tree present, and manifest metadata complete.
 */
import { closeSync, existsSync, lstatSync, openSync, readSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { hashTree } from './prepare-vendor-sources.mjs'

const LFS_POINTER_PREFIX = 'version https://git-lfs.github.com/spec/v1'
const MAX_BLOB_BYTES = 100 * 1024 * 1024
const REQUIRED_UPSTREAM_FILES = [
  'LICENSE.txt',
  'android/settings.gradle.kts',
  'android/sdk/CMakeLists.txt',
  'web/packages/web-sdk/package.json',
  'web/packages/web-sdk/wasm/CMakeLists.txt'
]

function looksLikeLfsPointer(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(256)
    const bytes = readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytes).toString('utf8').startsWith(LFS_POINTER_PREFIX)
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function walkFiles(root, skip = new Set(['.git', '.cxx', '.gradle', '.kotlin', 'build', 'out'])) {
  const files = []
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) files.push(full)
      else if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) files.push(full)
    }
  }
  visit(root)
  return files
}

export function verifyMirror(rootDir) {
  const root = resolve(rootDir)
  const errors = []
  const manifestPath = join(root, 'mirror-manifest.json')
  if (!existsSync(manifestPath)) {
    errors.push('missing mirror-manifest.json')
    return { ok: false, errors, files: 0 }
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    errors.push(`invalid mirror-manifest.json: ${error.message}`)
    return { ok: false, errors, files: 0 }
  }
  if (!manifest.upstream?.tag || !manifest.upstream?.commit) {
    errors.push('mirror-manifest.json must record upstream.tag and upstream.commit')
  }
  for (const required of REQUIRED_UPSTREAM_FILES) {
    if (!existsSync(join(root, required))) errors.push(`missing upstream source file: ${required}`)
  }
  if (!existsSync(join(root, 'vendor-sources'))) errors.push('missing vendor-sources directory')
  if (!existsSync(join(root, 'web/node_modules'))) errors.push('missing vendored web/node_modules directory')

  const rnnoisePatch = join(root, 'cmake/patches/rnnoise.patch')
  if (existsSync(rnnoisePatch)) {
    const size = statSync(rnnoisePatch).size
    if (looksLikeLfsPointer(rnnoisePatch)) errors.push('cmake/patches/rnnoise.patch is still an LFS pointer')
    if (size >= MAX_BLOB_BYTES) errors.push('cmake/patches/rnnoise.patch exceeds GitHub 100 MB blob limit; apply it to vendor-sources/rnnoise instead')
  }
  const rnnoiseSource = join(root, 'vendor-sources', 'rnnoise')
  if (!existsSync(rnnoiseSource)) {
    errors.push('missing vendored RNNoise source at vendor-sources/rnnoise')
  } else if (!existsSync(join(rnnoiseSource, 'src/rnnoise_data.c')) && !existsSync(join(rnnoiseSource, 'src/rnnoise_data_little.c'))) {
    errors.push('vendor-sources/rnnoise does not contain the applied RNNoise weight sources')
  }

  let files = 0
  if (existsSync(root)) {
    for (const file of walkFiles(root)) {
      files += 1
      let stat
      try { stat = lstatSync(file) } catch { continue }
      if (stat.isSymbolicLink()) {
        errors.push(`symlinks are not allowed in the mirror: ${relative(root, file)}`)
        continue
      }
      if (stat.size >= MAX_BLOB_BYTES) errors.push(`file exceeds GitHub 100 MB blob limit: ${relative(root, file)}`)
      if (stat.size < 1024 && looksLikeLfsPointer(file)) {
        errors.push(`Git LFS pointer materialization missing: ${relative(root, file)}`)
      }
      if (file.endsWith('.gitattributes') && readFileSync(file, 'utf8').match(/filter=lfs|diff=lfs|merge=lfs/)) {
        errors.push(`Git LFS attribute rule still present: ${relative(root, file)}`)
      }
    }
  }

  const dependencyPins = manifest.dependencies ?? manifest.vendorSources
  if (!Array.isArray(dependencyPins) || dependencyPins.length === 0) {
    errors.push('mirror-manifest.json must record vendored dependency pins/checksums')
  } else {
    for (const dep of dependencyPins) {
      if (!dep?.dest) continue
      const depPath = join(root, dep.dest)
      if (!existsSync(depPath)) {
        errors.push(`missing vendored dependency path: ${dep.dest}`)
        continue
      }
      if (dep.sha256) {
        const actual = hashTree(depPath)
        if (actual !== dep.sha256) errors.push(`checksum mismatch for vendored dependency ${dep.name}: ${dep.dest}`)
      }
    }
  }

  return { ok: errors.length === 0, errors, files, manifest }
}

if (process.argv[1] && process.argv[1].endsWith('verify-mirror.mjs')) {
  const root = process.argv[2] ?? process.cwd()
  const result = verifyMirror(root)
  if (!result.ok) {
    for (const error of result.errors) console.error(`- ${error}`)
    process.exit(1)
  }
  console.log(`Verified GigaEdge source mirror at ${resolve(root)} (${result.files} files)`)
}
