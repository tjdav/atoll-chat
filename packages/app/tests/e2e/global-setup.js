import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('../..', import.meta.url))
const rootDir = fileURLToPath(new URL('../../../..', import.meta.url))
const script = fileURLToPath(new URL('../../scripts/start-e2e-server.sh', import.meta.url))
const pidFile = '/tmp/opencode/atoll-e2e-server.pid'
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
  if (!process.env.ATOLL_E2E_BASE_URL) return

  execFileSync('pnpm', ['exec', 'coralite', 'build'], {
    cwd: appDir,
    env: { ...process.env, CORALITE_MODE: 'testing', CORALITE_PRESERVE_TESTID: 'true' },
    stdio: 'inherit'
  })

  if (await healthy()) {
    console.log('[e2e] reusing already-running local server')
    writeFileSync(pidFile, '')
    return
  }

  if (existsSync(pidFile)) {
    const previous = readFileSync(pidFile, 'utf8').trim()
    if (previous) {
      try { process.kill(Number(previous), 'SIGTERM') } catch {}
    }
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
      console.log('[e2e] local server ready')
      return
    }
    await sleep(500)
  }

  throw new Error(`[e2e] local server did not become healthy at ${baseUrl}`)
}
