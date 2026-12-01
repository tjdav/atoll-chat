import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('../..', import.meta.url))
const rootDir = fileURLToPath(new URL('../../../..', import.meta.url))
const serverDir = join(rootDir, 'server')
const script = fileURLToPath(new URL('../../scripts/start-e2e-server.sh', import.meta.url))
const tmpDir = '/tmp/opencode'
const pidFile = `${tmpDir}/atoll-e2e-server.pid`
const baseUrl = process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:8080'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function healthy() {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  } catch {
    return false
  }
}

export default async function globalSetup() {
  mkdirSync(tmpDir, { recursive: true })

  execFileSync('pnpm', ['exec', 'coralite', 'build'], {
    cwd: appDir,
    env: { ...process.env, CORALITE_MODE: 'testing', CORALITE_PRESERVE_TESTID: 'true' },
    stdio: 'inherit'
  })

  if (await healthy()) {
    console.log(`[e2e] reusing already-running server at ${baseUrl}`)
    writeFileSync(pidFile, '')
    return
  }

  if (existsSync(pidFile)) {
    const previous = readFileSync(pidFile, 'utf8').trim()
    if (previous) {
      try { process.kill(Number(previous), 'SIGTERM') } catch {}
    }
  }

  console.log('[e2e] building Rust server binary...')
  execFileSync('cargo', ['build', '--bin', 'server'], {
    cwd: serverDir,
    env: process.env,
    stdio: 'inherit'
  })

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
      return
    }
    await sleep(500)
  }

  throw new Error(`[e2e] Rust + SQLite server did not become healthy at ${baseUrl}`)
}
