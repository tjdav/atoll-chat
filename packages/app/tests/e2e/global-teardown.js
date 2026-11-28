import { existsSync, readFileSync, unlinkSync } from 'node:fs'

const pidFile = '/tmp/opencode/atoll-e2e-server.pid'

export default async function globalTeardown() {
  if (!existsSync(pidFile)) return
  const pid = Number(readFileSync(pidFile, 'utf8').trim())
  unlinkSync(pidFile)
  if (!pid) return

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
}
