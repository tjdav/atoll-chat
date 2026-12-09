import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const DOCS = new URL('../docs/', import.meta.url).pathname

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return walk(path)
  return name.endsWith('.md') ? [path] : []
})

test('extension authoring guide exists and its links resolve', () => {
  const files = walk(DOCS)
  assert.ok(files.length >= 12, `expected the full guide set, found ${files.length}`)

  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    for (const match of content.matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)) {
      const target = join(file, '..', match[1])
      assert.ok(existsSync(target), `${file}: broken link ${match[1]}`)
    }
  }
})
