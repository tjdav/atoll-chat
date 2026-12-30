import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const tinyasrRoot = join(repoRoot, 'packages', 'capacitor-whisper', 'third_party', 'tinyasr')
const outDir = join(appRoot, 'public', 'assets')
const outFile = join(outDir, 'tinyasr.wasm')
const targetDir = join(appRoot, 'node_modules', '.cache', 'tinyasr-wasm')

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
  }
  return result
}

const capture = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`)
  return result.stdout.trim()
}

const rustc = process.env.RUSTC || 'rustc'
const cargo = process.env.CARGO || 'cargo'
const sysroot = capture(rustc, ['--print', 'sysroot'])
const rustlib = join(sysroot, 'lib', 'rustlib')
let rustLld = null
for (const entry of readdirSync(rustlib)) {
  for (const name of ['rust-lld', 'rust-lld.exe']) {
    const candidate = join(rustlib, entry, 'bin', name)
    if (existsSync(candidate)) {
      rustLld = candidate
      break
    }
  }
  if (rustLld) break
}
if (!rustLld) throw new Error('rust-lld not found in rustup sysroot')

mkdirSync(outDir, { recursive: true })
mkdirSync(targetDir, { recursive: true })

run(cargo, [
  'build',
  '--release',
  '--features', 'c-api',
  '--target', 'wasm32-unknown-unknown',
  '--manifest-path', join(tinyasrRoot, 'Cargo.toml')
], {
  env: {
    ...process.env,
    CARGO_TARGET_DIR: targetDir,
    RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C target-feature=+simd128`.trim()
  }
})

const staticLib = join(targetDir, 'wasm32-unknown-unknown', 'release', 'libtinyasr.a')
const exports = [
  'tinyasr_version',
  'tinyasr_load',
  'tinyasr_free',
  'tinyasr_set_para',
  'tinyasr_session_new',
  'tinyasr_session_set_context',
  'tinyasr_session_push',
  'tinyasr_session_finish',
  'tinyasr_session_free',
  'tinyasr_file_new',
  'tinyasr_file_set_context',
  'tinyasr_file_push',
  'tinyasr_file_finish',
  'tinyasr_file_next',
  'tinyasr_file_free',
  'tinylid_load',
  'tinylid_free',
  'tinylid_set_vad',
  'tinylid_detect',
  'tinylid_alloc',
  'tinylid_dealloc'
]

run(rustLld, [
  '-flavor', 'wasm',
  '--no-entry',
  '--allow-undefined',
  '--whole-archive',
  staticLib,
  ...exports.map((name) => `--export=${name}`),
  '-o', outFile
])

console.log(`TinyASR WASM written to ${outFile}`)
