import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmpDir = process.env.ATOLL_E2E_DIR || join(tmpdir(), 'atoll-e2e')
const pidFiles = [
  process.env.ATOLL_E2E_PID_FILE || join(tmpDir, 'server.pid'),
  join(tmpDir, 'engine.pid'),
  join(tmpDir, 'runtime.pid')
]

export default async function globalTeardown() {
  for (const pidFile of pidFiles) {
    if (!existsSync(pidFile)) continue
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    unlinkSync(pidFile)
    if (!pid) continue

    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      try { process.kill(pid, 'SIGTERM') } catch {}
    }
  }
}
