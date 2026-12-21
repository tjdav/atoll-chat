#!/usr/bin/env node
/**
 * Enforces the E2E tagging convention from docs/plan/e2e-coverage-matrix.md:
 *
 * - every Playwright test title carries at least one known `@<area>` tag
 * - only known tags are used
 * - a test title is unique across the app and live suites
 * - every area used by a test is documented in the coverage matrix
 *
 * Run with `pnpm --filter @atoll/app check:tests`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const AREAS = new Set([
  'auth', 'shell', 'chat', 'attachments', 'calls', 'sessions',
  'curation', 'settings', 'security', 'admin', 'realtime', 'a11y'
])
const MODIFIERS = new Set(['critical', 'slow', 'native', 'responsive'])

const testsDir = fileURLToPath(new URL('../tests', import.meta.url))
const matrixPath = fileURLToPath(new URL('../../../docs/plan/e2e-coverage-matrix.md', import.meta.url))
const matrix = readFileSync(matrixPath, 'utf8')

const specFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name)
  if (entry.isDirectory()) return specFiles(path)
  return entry.name.endsWith('.spec.js') ? [path] : []
})

const errors = []
const seen = new Map()

for (const file of specFiles(testsDir)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, index) => {
    const match = line.match(/^\s*test\('([^']+)'/)
    if (!match) return
    const title = match[1]
    const where = `${file.replace(`${testsDir}/`, '')}:${index + 1}`
    const tags = [...title.matchAll(/@([a-z0-9-]+)/g)].map((tag) => tag[1])
    const areas = tags.filter((tag) => AREAS.has(tag))

    if (areas.length === 0) errors.push(`${where}: missing @<area> tag: ${title}`)
    for (const tag of tags) {
      if (!AREAS.has(tag) && !MODIFIERS.has(tag)) errors.push(`${where}: unknown tag @${tag}`)
    }
    for (const area of areas) {
      if (!matrix.includes(`@${area}`)) errors.push(`${where}: area @${area} is not in the coverage matrix`)
    }

    const key = title.replace(/\s*@[a-z0-9-]+/g, '').trim()
    if (seen.has(key)) errors.push(`${where}: duplicate test title (also in ${seen.get(key)}): ${title}`)
    else seen.set(key, where)
  })
}

if (errors.length > 0) {
  console.error(`E2E tag check failed (${errors.length}):`)
  for (const error of errors) console.error(`  ${error}`)
  process.exit(1)
}
console.log(`E2E tags OK: ${seen.size} tests classified across ${specFiles(testsDir).length} spec files`)
