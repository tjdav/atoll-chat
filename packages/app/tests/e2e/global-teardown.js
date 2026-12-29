import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmpDir = process.env.ATOLL_E2E_DIR || join(tmpdir(), 'atoll-e2e')
const pidFile = process.env.ATOLL_E2E_PID_FILE || join(tmpDir, 'server.pid')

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
