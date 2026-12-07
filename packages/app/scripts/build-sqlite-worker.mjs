import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = join(root, 'public', 'assets')
mkdirSync(outDir, { recursive: true })

await build({
  entryPoints: [join(root, 'src', 'lib', 'storage', 'workers', 'sqlite.worker.js')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: join(outDir, 'sqlite-worker.js'),
  logLevel: 'warning'
})

copyFileSync(
  join(root, 'node_modules', '@sqlite.org', 'sqlite-wasm', 'dist', 'sqlite3.wasm'),
  join(outDir, 'sqlite3.wasm')
)

console.log('SQLite worker assets written to public/assets/')
