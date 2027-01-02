import { spawn, execFileSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('../..', import.meta.url))
const rootDir = fileURLToPath(new URL('../../../..', import.meta.url))
const serverDir = join(rootDir, 'server')
const script = fileURLToPath(new URL('../../scripts/start-e2e-server.sh', import.meta.url))
const tmpDir = process.env.ATOLL_E2E_DIR || join(tmpdir(), 'atoll-e2e')
const pidFile = process.env.ATOLL_E2E_PID_FILE || join(tmpDir, 'server.pid')
const enginePidFile = join(tmpDir, 'engine.pid')
const runtimePidFile = join(tmpDir, 'runtime.pid')
const runtimeKeystore = join(tmpDir, 'runtime.enc')
const baseUrl = process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:8080'
const botsEnabled = process.env.ATOLL_E2E_BOTS === '1'
const engineUrl = process.env.BOT_ENGINE_URL ?? 'http://127.0.0.1:18090'
const engineBind = engineUrl.replace(/^https?:\/\//, '')
const engineToken = process.env.BOT_ENGINE_SERVICE_TOKEN ?? 'e2e-engine-token'
const runtimeToken = process.env.BOT_RUNTIME_ENROLLMENT_TOKEN ?? 'e2e-runtime-token'
const targetDir = process.env.CARGO_TARGET_DIR || join(serverDir, 'target')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const killPidFile = (file) => {
  if (!existsSync(file)) return
  const pid = Number(readFileSync(file, 'utf8').trim())
  unlinkSync(file)
  if (!pid) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
}

const spawnDetached = (binary, extraEnv, logFile) => {
  const fd = openSync(logFile, 'a')
  const child = spawn(binary, [], {
    cwd: rootDir,
    detached: true,
    stdio: ['ignore', fd, fd],
    env: { ...process.env, ...extraEnv }
  })
  child.unref()
  closeSync(fd)
  return child
}

async function healthy() {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  } catch {
    return false
  }
}

async function engineHealthy() {
  try {
    const response = await fetch(`${engineUrl}/v1/health`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  } catch {
    return false
  }
}

export default async function globalSetup() {
  mkdirSync(tmpDir, { recursive: true })

  execFileSync(process.execPath, ['scripts/build-sqlite-worker.mjs'], {
    cwd: appDir,
    stdio: 'inherit'
  })
  execFileSync('pnpm', ['exec', 'coralite', 'build'], {
    cwd: appDir,
    env: { ...process.env, CORALITE_MODE: 'testing', CORALITE_PRESERVE_TESTID: 'true' },
    stdio: 'inherit'
  })

  // Always start from a clean database: stop a server left over from a
  // previous run (it is restarted with a wiped SQLite file below). An
  // explicitly configured ATOLL_E2E_BASE_URL is reused deliberately.
  const explicitServer = Boolean(process.env.ATOLL_E2E_BASE_URL)
  if (await healthy()) {
    if (explicitServer) {
      console.log(`[e2e] reusing configured server at ${baseUrl}`)
      if (botsEnabled) console.log('[e2e] ATOLL_E2E_BOTS is ignored when reusing an external server')
      writeFileSync(pidFile, '')
      return
    }
    console.log(`[e2e] stopping the leftover server at ${baseUrl} for a clean database`)
    killPidFile(pidFile)
    for (let attempt = 0; attempt < 60 && await healthy(); attempt += 1) await sleep(250)
    if (await healthy()) {
      throw new Error(`[e2e] a server is already running at ${baseUrl} and cannot be stopped by the harness; stop it or set ATOLL_E2E_BASE_URL to reuse it deliberately`)
    }
  }

  killPidFile(pidFile)
  killPidFile(enginePidFile)
  killPidFile(runtimePidFile)

  console.log('[e2e] building Rust server binaries...')
  const cargoArgs = botsEnabled
    ? ['build', '-p', 'server', '-p', 'bobtail-engine', '-p', 'bot-runtime', '--bins']
    : ['build', '--bin', 'server']
  execFileSync('cargo', cargoArgs, {
    cwd: serverDir,
    env: process.env,
    stdio: 'inherit'
  })

  if (botsEnabled) {
    for (const file of [runtimeKeystore, join(tmpDir, 'engine.log'), join(tmpDir, 'runtime.log')]) {
      try { unlinkSync(file) } catch {}
    }
    const engine = spawnDetached(
      join(targetDir, 'debug', 'bobtail-engine'),
      {
        BOBTAIL_ENGINE_BIND: engineBind,
        BOBTAIL_ENGINE_PROFILE: 'test',
        BOBTAIL_LLM_PROVIDER: 'stub',
        BOBTAIL_REVIEWER_PROVIDER: 'stub',
        BOBTAIL_ENGINE_SERVICE_TOKEN: engineToken
      },
      join(tmpDir, 'engine.log')
    )
    writeFileSync(enginePidFile, String(engine.pid))
    let engineReady = false
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await engineHealthy()) {
        engineReady = true
        break
      }
      await sleep(250)
    }
    if (!engineReady) {
      throw new Error(`[e2e] bobtail-engine did not become healthy at ${engineUrl} (see ${join(tmpDir, 'engine.log')})`)
    }
    console.log(`[e2e] bobtail-engine ready at ${engineUrl}`)
  }

  const child = spawn('bash', [script], {
    cwd: rootDir,
    detached: true,
    stdio: 'ignore',
    env: process.env
  })
  child.unref()
  writeFileSync(pidFile, String(child.pid))

  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await healthy()) {
      console.log(`[e2e] Rust + SQLite server ready at ${baseUrl}`)
      break
    }
    await sleep(500)
  }
  if (!(await healthy())) {
    throw new Error(`[e2e] Rust + SQLite server did not become healthy at ${baseUrl}`)
  }

  if (botsEnabled) {
    const runtime = spawnDetached(
      join(targetDir, 'debug', 'atoll-bot-runtime'),
      {
        ATOLL_SERVER_URL: baseUrl,
        ATOLL_RUNTIME_ID: 'rt_e2e',
        ATOLL_RUNTIME_ENROLLMENT_TOKEN: runtimeToken,
        ATOLL_RUNTIME_MASTER_KEY: Buffer.alloc(32, 9).toString('base64url'),
        ATOLL_RUNTIME_KEYSTORE_PATH: runtimeKeystore,
        ATOLL_RUNTIME_POLL_MS: '100',
        ATOLL_RUNTIME_HEARTBEAT_MS: '5000',
        BOT_RUNTIME_MLS_ENABLED: process.env.BOT_RUNTIME_MLS_ENABLED ?? 'true'
      },
      join(tmpDir, 'runtime.log')
    )
    writeFileSync(runtimePidFile, String(runtime.pid))
    let enrolled = false
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (existsSync(runtimeKeystore)) {
        enrolled = true
        break
      }
      await sleep(250)
    }
    if (!enrolled) {
      throw new Error(`[e2e] bot runtime did not enroll against ${baseUrl} (see ${join(tmpDir, 'runtime.log')})`)
    }
    console.log('[e2e] bot runtime enrolled')
  }
}
