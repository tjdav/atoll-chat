/**
 * Copies the generic `GOOGLE_SERVICES_JSON` build input into the generated
 * Android project when present. Runs after Trapeze in `capacitor:sync:after`
 * and is safe to run repeatedly; credentials are never committed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
const androidDir = path.join(appDir, 'android')
if (!fs.existsSync(androidDir)) {
  // iOS-only syncs and web builds have no generated Android project.
  process.exit(0)
}

const source = process.env.GOOGLE_SERVICES_JSON?.trim()
if (!source) process.exit(0)
const sourcePath = path.resolve(source)
if (!fs.existsSync(sourcePath)) {
  console.error(`GOOGLE_SERVICES_JSON points to a missing file: ${sourcePath}`)
  process.exit(1)
}
const destination = path.join(androidDir, 'app', 'google-services.json')
fs.mkdirSync(path.dirname(destination), { recursive: true })
fs.copyFileSync(sourcePath, destination)
console.log(`Android push config: copied ${sourcePath} to app/google-services.json`)
