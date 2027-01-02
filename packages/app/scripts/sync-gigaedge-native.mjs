#!/usr/bin/env node
/**
 * Fetches the pinned GigaEdge Enhance Android SDK release archive, verifies its
 * checksum, and stages the SDK + quality48 model AARs as a local Maven
 * repository for `@atoll/capacitor-call-audio`'s Android build.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = fileURLToPath(new URL('.', import.meta.url))
const appDir = join(scriptDir, '..')
if (process.env.FDROID_BUILD === '1') {
  throw new Error('F-Droid builds must build GigaEdge from source via build-gigaedge-from-source.mjs; release downloads are disabled')
}

export const GIGAEDGE_NATIVE_VERSION = '1.0.0'
export const GIGAEDGE_NATIVE_ZIP_URL = `https://github.com/salute-developers/giga-edge-enhance/releases/download/v${GIGAEDGE_NATIVE_VERSION}/gigaedge-enhance-android-v${GIGAEDGE_NATIVE_VERSION}.zip`
export const GIGAEDGE_NATIVE_ZIP_SHA256 = '4a47d62193731b300549772b701145abe1978cc73a5d0ae6a3138b73fe7ecf35'
export const GIGAEDGE_NATIVE_M2_ROOT = join(appDir, '..', 'capacitor-call-audio', 'android', 'libs', 'm2')
const cacheDir = join(appDir, 'node_modules', '.cache', 'gigaedge')
const cachedZip = join(cacheDir, `gigaedge-enhance-android-v${GIGAEDGE_NATIVE_VERSION}.zip`)

const ARTIFACTS = [
  {
    zipEntry: 'gigaedge-enhance-sdk-release.aar',
    artifact: 'gigaedge-enhance-sdk',
    sha256: '4a16b94e361a90d095476208afd026791aec747bfcc9324461d98168160e8a72'
  },
  {
    zipEntry: 'gigaedge-enhance-model-quality48-release.aar',
    artifact: 'gigaedge-enhance-model-quality48',
    sha256: '338198190c7c3c7ae92557b3f78e2e7099063d16a83b22cb1c8fa2b83dd9231c'
  }
]

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function assertChecksum(bytes, expected, label) {
  const actual = sha256(bytes)
  if (actual !== expected) {
    throw new Error(`${label} checksum mismatch: expected ${expected}, got ${actual}`)
  }
}

async function ensureZip({ fetchImpl = globalThis.fetch } = {}) {
  mkdirSync(cacheDir, { recursive: true })
  const envOverride = process.env.GIGAEDGE_ANDROID_ZIP
  if (envOverride && existsSync(envOverride)) {
    const bytes = readFileSync(envOverride)
    assertChecksum(bytes, GIGAEDGE_NATIVE_ZIP_SHA256, 'GigaEdge Android SDK zip override')
    writeFileSync(cachedZip, bytes)
    return
  }
  if (existsSync(cachedZip)) {
    try {
      assertChecksum(readFileSync(cachedZip), GIGAEDGE_NATIVE_ZIP_SHA256, 'cached GigaEdge Android SDK zip')
      return
    } catch {
      rmSync(cachedZip, { force: true })
    }
  }
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable to download the GigaEdge Android SDK')
  const response = await fetchImpl(GIGAEDGE_NATIVE_ZIP_URL, { redirect: 'follow' })
  if (!response?.ok) {
    throw new Error(`Failed to download GigaEdge Android SDK (${response?.status ?? 'no status'}) from ${GIGAEDGE_NATIVE_ZIP_URL}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  assertChecksum(bytes, GIGAEDGE_NATIVE_ZIP_SHA256, 'GigaEdge Android SDK zip')
  writeFileSync(cachedZip, bytes)
}

function extractEntry(entry) {
  const result = spawnSync('unzip', ['-p', cachedZip, entry], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`unzip ${entry} failed: ${result.stderr?.toString().trim() ?? result.status}`)
  }
  return result.stdout
}

export async function syncGigaEdgeNativeAssets ({
  outputDir = GIGAEDGE_NATIVE_M2_ROOT,
  fetchImpl = globalThis.fetch,
  quiet = false
} = {}) {
  await ensureZip({ fetchImpl })
  for (const item of ARTIFACTS) {
    const bytes = extractEntry(item.zipEntry)
    assertChecksum(bytes, item.sha256, `${item.artifact} AAR`)
    const dir = join(outputDir, 'local', 'gigaedge', item.artifact, GIGAEDGE_NATIVE_VERSION)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${item.artifact}-${GIGAEDGE_NATIVE_VERSION}.aar`), bytes)
    writeFileSync(join(dir, `${item.artifact}-${GIGAEDGE_NATIVE_VERSION}.pom`), `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>local.gigaedge</groupId>
  <artifactId>${item.artifact}</artifactId>
  <version>${GIGAEDGE_NATIVE_VERSION}</version>
  <packaging>aar</packaging>
</project>
`)
  }
  if (!quiet) {
    console.log(`Staged GigaEdge Enhance Android SDK v${GIGAEDGE_NATIVE_VERSION} at ${outputDir}`)
  }
  return { outputDir, version: GIGAEDGE_NATIVE_VERSION }
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  await syncGigaEdgeNativeAssets()
}
