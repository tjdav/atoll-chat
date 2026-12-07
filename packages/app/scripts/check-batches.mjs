import { readdirSync } from 'node:fs'
import { TEST_BATCHES } from '../test-batches.js'

const files = readdirSync(new URL('../tests/', import.meta.url))
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => `tests/${name}`)
  .sort()

const owner = new Map()
const duplicates = []
for (const [batch, entries] of Object.entries(TEST_BATCHES)) {
  for (const file of entries) {
    if (owner.has(file)) duplicates.push(`${file} (${owner.get(file)} + ${batch})`)
    owner.set(file, batch)
  }
}

const missing = files.filter((file) => !owner.has(file))
const unknown = [...owner.keys()].filter((file) => !files.includes(file))

if (missing.length || unknown.length || duplicates.length) {
  if (missing.length) console.error(`Unbatched test files:\n  ${missing.join('\n  ')}`)
  if (unknown.length) console.error(`Batched but missing files:\n  ${unknown.join('\n  ')}`)
  if (duplicates.length) console.error(`Duplicated test files:\n  ${duplicates.join('\n  ')}`)
  process.exit(1)
}

console.log(`OK: ${files.length} test file(s) across ${Object.keys(TEST_BATCHES).length} batch(es)`)
