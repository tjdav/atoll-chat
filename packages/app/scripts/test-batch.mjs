import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TEST_BATCHES } from '../test-batches.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const [batch, ...rest] = process.argv.slice(2)

if (!batch || !TEST_BATCHES[batch]) {
  console.error(`Unknown batch '${batch ?? ''}'. Available: ${Object.keys(TEST_BATCHES).join(', ')}`)
  process.exit(1)
}

const args = ['--test']
for (let index = 0; index < rest.length; index += 1) {
  if (rest[index] === '--grep' && rest[index + 1] !== undefined) {
    args.push('--test-name-pattern', rest[index + 1])
    index += 1
  } else {
    args.push(rest[index])
  }
}

const result = spawnSync(process.execPath, [...args, ...TEST_BATCHES[batch]], {
  cwd: root,
  stdio: 'inherit'
})

process.exit(result.status ?? 1)
