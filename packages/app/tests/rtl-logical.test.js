import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SRC = new URL('../src/', import.meta.url).pathname

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return walk(path)
  return path.endsWith('.html') ? [path] : []
})

// Physical directions that break under dir=rtl. Use the logical equivalent:
// margin-inline-*, padding-inline-*, border-inline-*, inset-inline-*, text-align start/end.
const PHYSICAL = /(margin|padding|border)-(left|right)(-[a-z]+)?:|text-align:\s*(left|right)|^\s*(left|right):/

test('app styles use logical properties for RTL readiness', () => {
  const offenders = []
  for (const file of walk(SRC)) {
    const lines = readFileSync(file, 'utf8').split('\n')
    for (const [index, line] of lines.entries()) {
      // Pointer-anchored coordinates are direction-independent: allow an
      // explicit `// rtl-ignore` marker with a reason.
      if (line.includes('// rtl-ignore')) continue
      if (PHYSICAL.test(line)) offenders.push(`${file.replace(SRC, '')}:${index + 1}: ${line.trim()}`)
    }
  }
  assert.deepEqual(offenders, [], `physical CSS properties found:\n${offenders.join('\n')}`)
})
