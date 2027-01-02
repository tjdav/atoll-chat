import { copyFile, mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const designRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagesRoot = resolve(designRoot, '..')
const uiComponents = resolve(packagesRoot, 'ui/components')
const chatComponents = resolve(packagesRoot, 'app/src/extensions/chat/components')
const generatedRoot = resolve(designRoot, '.generated')
// Mirror the app's src/extensions/chat/components depth so relative dynamic
// imports in the real app components resolve through the app lib symlink.
const outDir = resolve(generatedRoot, 'src/extensions/chat/components')
const appComponents = ['chat-room-create.html', 'chat-room-avatar-picker.html']

await rm(generatedRoot, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })
await symlink('../../../app/src/lib', resolve(generatedRoot, 'src/lib'))
for (const name of await readdir(uiComponents)) {
  // app-auth imports a package only linked into @atoll/ui; no design page uses it.
  if (!name.endsWith('.html') || name === 'app-auth.html') continue
  await copyFile(resolve(uiComponents, name), resolve(outDir, name))
}
for (const name of appComponents) {
  await copyFile(resolve(chatComponents, name), resolve(outDir, name))
}
const fixtureComponents = resolve(designRoot, 'fixture-components')
for (const name of await readdir(fixtureComponents).catch(() => [])) {
  if (!name.endsWith('.html')) continue
  await copyFile(resolve(fixtureComponents, name), resolve(outDir, name))
}
