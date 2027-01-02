#!/usr/bin/env node
/**
 * Source-build path for GigaEdge Enhance (native Android SDK + Web SDK/WASM).
 *
 * Used by the F-Droid build recipe. It never downloads GigaEdge release
 * archives or prebuilt AARs: it expects GIGAEDGE_SOURCE_DIR to point at the
 * pinned Atoll source mirror submodule whose Git LFS assets are materialized
 * as regular blobs and whose CMake/npm dependencies are vendored for offline
 * builds.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyMirror } from '../../../tools/gigaedge-source-mirror/verify-mirror.mjs'

const scriptDir = fileURLToPath(new URL('.', import.meta.url))
const appDir = join(scriptDir, '..')
const repoRoot = join(appDir, '..', '..')
export const GIGAEDGE_VERSION = '1.0.0'
export const GIGAEDGE_MODELS = Object.freeze(['quality48', 'fast8'])

/** Maps vendored CPM package sources from the mirror manifest to CPM env overrides. */
export function vendorCpmEnv(sourceDir) {
  const manifestPath = join(sourceDir, 'mirror-manifest.json')
  if (!existsSync(manifestPath)) return {}
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const env = {}
  for (const dep of manifest.dependencies ?? []) {
    if (dep.type !== 'git' || !dep.name || !dep.dest) continue
    const localPath = join(sourceDir, dep.dest)
    if (!existsSync(localPath)) continue
    env[`CPM_${dep.name}_SOURCE`] = localPath
  }
  return env
}

export function resolveEmscriptenSdk(sourceDir, env = process.env) {
  const fromEnv = env.EMSDK
  const toolchain = (sdk) => join(sdk, 'upstream', 'emscripten', 'cmake', 'Modules', 'Platform', 'Emscripten.cmake')
  if (fromEnv && existsSync(toolchain(fromEnv))) return fromEnv
  for (const candidate of ['/usr/share/emscripten']) {
    if (!existsSync(join(candidate, 'cmake', 'Modules', 'Platform', 'Emscripten.cmake'))) continue
    const shim = join(tmpdir(), 'gigaedge-emsdk-shim')
    const upstream = join(shim, 'upstream')
    const link = join(upstream, 'emscripten')
    mkdirSync(upstream, { recursive: true })
    if (!existsSync(link)) symlinkSync(candidate, link, 'dir')
    return shim
  }
  return fromEnv ?? null
}

export function sourceDirFromEnv(env = process.env) {
  const sourceDir = env.GIGAEDGE_SOURCE_DIR
  if (!sourceDir) {
    throw new Error('GIGAEDGE_SOURCE_DIR must point at the pinned GigaEdge source mirror for source builds')
  }
  const resolved = join(sourceDir)
  if (!existsSync(resolved)) throw new Error(`GIGAEDGE_SOURCE_DIR does not exist: ${resolved}`)
  if (env.FDROID_BUILD === '1') {
    const verification = verifyMirror(resolved)
    if (!verification.ok) {
      throw new Error(`GigaEdge source mirror verification failed:\n${verification.errors.map((error) => `- ${error}`).join('\n')}`)
    }
  }
  return resolved
}

export function findProtocBuildOutput(buildDir) {
  for (const candidate of [
    join(buildDir, 'protoc'),
    join(buildDir, 'bin', 'protoc'),
    join(buildDir, 'Release', 'protoc'),
    join(buildDir, 'Release', 'bin', 'protoc')
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function buildHostProtoc(sourceDir, { buildDir = join(tmpdir(), 'gigaedge-host-protoc') } = {}) {
  const protobufSource = join(sourceDir, 'vendor-sources', 'ort-protobuf')
  if (!existsSync(protobufSource)) {
    throw new Error(`missing vendored protobuf source at ${protobufSource}`)
  }
  const existing = findProtocBuildOutput(buildDir)
  if (existing) return existing
  mkdirSync(buildDir, { recursive: true })
  run('cmake', [
    '-S', protobufSource,
    '-B', buildDir,
    '-DCMAKE_BUILD_TYPE=Release',
    '-Dprotobuf_BUILD_TESTS=OFF',
    '-Dprotobuf_BUILD_PROTOC_BINARIES=ON',
    '-Dprotobuf_BUILD_LIBPROTOC=ON',
    '-Dprotobuf_INSTALL=OFF'
  ])
  run('cmake', ['--build', buildDir, '--target', 'protoc', '--parallel', '2'])
  const protoc = findProtocBuildOutput(buildDir)
  if (!protoc) throw new Error(`protoc build did not produce a binary in ${buildDir}`)
  return protoc
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

function findReleaseAar(dir) {
  if (!existsSync(dir)) return null
  for (const entry of readdirSync(dir)) {
    if (entry.endsWith('-release.aar')) return join(dir, entry)
  }
  return null
}

function stagePom(dir, artifact) {
  writeFileSync(join(dir, `${artifact}-${GIGAEDGE_VERSION}.pom`), `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>local.gigaedge</groupId>
  <artifactId>${artifact}</artifactId>
  <version>${GIGAEDGE_VERSION}</version>
  <packaging>aar</packaging>
</project>
`)
}

export function buildGigaEdgeNative(sourceDir, { outputRoot = join(repoRoot, 'packages', 'capacitor-call-audio', 'android', 'libs', 'm2') } = {}) {
  const androidDir = join(sourceDir, 'android')
  if (!existsSync(join(androidDir, 'gradlew'))) {
    throw new Error(`GigaEdge Android source is missing gradlew under ${androidDir}`)
  }
  const gradleArgs = [
    ':gigaedge-enhance-sdk:assembleRelease',
    ':gigaedge-enhance-model-quality48:assembleRelease'
  ]
  if (process.env.GIGAEDGE_GRADLE_OFFLINE === '1') gradleArgs.push('--offline')
  gradleArgs.push('--no-daemon')
  run('./gradlew', gradleArgs, {
    cwd: androidDir,
    env: {
      ...process.env,
      ...vendorCpmEnv(sourceDir),
      GIGAEDGE_OFFLINE: '1',
      GIGAEDGE_VENDOR_SOURCES: join(sourceDir, 'vendor-sources')
    }
  })

  const artifacts = [
    { artifact: 'gigaedge-enhance-sdk', source: findReleaseAar(join(androidDir, 'sdk', 'build', 'outputs', 'aar')) },
    { artifact: 'gigaedge-enhance-model-quality48', source: findReleaseAar(join(androidDir, 'model-quality48', 'build', 'outputs', 'aar')) }
  ]
  for (const item of artifacts) {
    if (!item.source) throw new Error(`GigaEdge source build did not produce ${item.artifact}`)
    const dir = join(outputRoot, 'local', 'gigaedge', item.artifact, GIGAEDGE_VERSION)
    mkdirSync(dir, { recursive: true })
    cpSync(item.source, join(dir, `${item.artifact}-${GIGAEDGE_VERSION}.aar`))
    stagePom(dir, item.artifact)
  }
  return { outputRoot }
}

export function buildGigaEdgeWeb(sourceDir, { outputDir = join(appDir, 'public', 'vendor', 'gigaedge', `v${GIGAEDGE_VERSION}`) } = {}) {
  const webDir = join(sourceDir, 'web')
  const packageDir = join(webDir, 'packages', 'web-sdk')
  if (!existsSync(join(webDir, 'package.json'))) {
    throw new Error(`GigaEdge Web source is missing under ${webDir}`)
  }
  if (!existsSync(join(webDir, 'node_modules'))) {
    throw new Error('GigaEdge Web source must be prepared with vendored node_modules for offline builds')
  }
  const protoc = buildHostProtoc(sourceDir)
  const emsdk = resolveEmscriptenSdk(sourceDir, process.env)
  if (!emsdk) throw new Error('Emscripten SDK not found (set EMSDK or install Debian emscripten 3.1.69)')
  const webEnv = {
    ...process.env,
    ...vendorCpmEnv(sourceDir),
    EMSDK: emsdk,
    GIGAEDGE_OFFLINE: '1',
    GIGAEDGE_VENDOR_SOURCES: join(sourceDir, 'vendor-sources'),
    ONNX_CUSTOM_PROTOC_EXECUTABLE: protoc,
    PROTOC_EXECUTABLE: protoc,
    PATH: `${join(sourceDir, 'web', 'node_modules', '.bin')}:${process.env.PATH ?? ''}`
  }
  run('cmake', ['--preset', 'wasm-release'], { cwd: sourceDir, env: webEnv })
  run('cmake', ['--build', '--preset', 'wasm-release'], { cwd: sourceDir, env: webEnv })
  run('cmake', ['--preset', 'wasm-dsp-release'], { cwd: sourceDir, env: webEnv })
  run('cmake', ['--build', '--preset', 'wasm-dsp-release'], { cwd: sourceDir, env: webEnv })
  run('npm', ['run', 'stage:wasm:release'], { cwd: webDir, env: webEnv })
  run('npm', ['run', 'build:web-sdk'], { cwd: webDir, env: webEnv })

  rmSync(outputDir, { recursive: true, force: true })
  const targetPackage = join(outputDir, 'package')
  mkdirSync(targetPackage, { recursive: true })
  const license = join(sourceDir, 'LICENSE.txt')
  if (existsSync(license)) cpSync(license, join(outputDir, 'LICENSE'))
  const readme = join(packageDir, 'README.md')
  if (existsSync(readme)) cpSync(readme, join(outputDir, 'README.md'))
  cpSync(join(packageDir, 'dist'), join(targetPackage, 'dist'), { recursive: true })
  cpSync(join(packageDir, 'generated', 'wasm'), join(targetPackage, 'generated', 'wasm'), { recursive: true })
  mkdirSync(join(targetPackage, 'models'), { recursive: true })
  for (const model of GIGAEDGE_MODELS) {
    cpSync(join(packageDir, 'models', `${model}.enhance`), join(targetPackage, 'models', `${model}.enhance`))
  }
  // The app expects serialize-error vendored beside the SDK by the staging script.
  const serializeError = join(packageDir, 'node_modules', 'serialize-error')
  const fallbackSerializeError = join(webDir, 'node_modules', 'serialize-error')
  const serializeSource = existsSync(serializeError) ? serializeError : fallbackSerializeError
  if (!existsSync(serializeSource)) throw new Error('serialize-error must be vendored in the GigaEdge source mirror')
  const vendorDir = join(targetPackage, 'dist', 'vendor', 'serialize-error')
  mkdirSync(vendorDir, { recursive: true })
  for (const name of ['index.js', 'error-constructors.js', 'license']) {
    const source = join(serializeSource, name)
    if (existsSync(source)) cpSync(source, join(vendorDir, name === 'license' ? 'LICENSE' : name))
  }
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
  writeFileSync(join(outputDir, 'preload-manifest.json'), `${JSON.stringify({
    version: GIGAEDGE_VERSION,
    urls: manifestFiles.sort().map((relative) => `${assetBase}/package/${relative}`)
  }, null, 2)}\n`)
  writeFileSync(join(outputDir, 'SOURCE.txt'), [
    `GigaEdge Enhance ${GIGAEDGE_VERSION} built from source mirror`,
    'Build: source-built native SDK and web/WASM SDK; no release archives or prebuilt AARs',
    ''
  ].join('\n'))
  return { outputDir, version: GIGAEDGE_VERSION, models: GIGAEDGE_MODELS }
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  const sourceDir = sourceDirFromEnv()
  if (process.env.GIGAEDGE_BUILD_TARGET !== 'web') buildGigaEdgeNative(sourceDir)
  if (process.env.GIGAEDGE_BUILD_TARGET !== 'native') buildGigaEdgeWeb(sourceDir)
  console.log(`Built GigaEdge ${GIGAEDGE_VERSION} from source at ${sourceDir}`)
}
