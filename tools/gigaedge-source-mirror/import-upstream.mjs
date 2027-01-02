#!/usr/bin/env node
/**
 * Imports a pinned upstream GigaEdge release into the source mirror as a
 * snapshot: checks out the tag, materializes Git LFS files, removes VCS
 * metadata and writes a mirror manifest skeleton.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]
    if (value.startsWith('--')) {
      args[value.slice(2)] = argv[i + 1]
      i += 1
    }
  }
  return args
}

function stripLfsAttributes(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) stripLfsAttributes(full)
    else if (entry.name === '.gitattributes') {
      const kept = readFileSync(full, 'utf8')
        .split('\n')
        .filter((line) => !/filter=lfs|diff=lfs|merge=lfs/.test(line))
        .join('\n')
      writeFileSync(full, kept)
    }
  }
}

export function importUpstream({ source, tag, out }) {
  if (!source || !tag || !out) throw new Error('usage: import-upstream.mjs --source <repo> --tag <tag> --out <dir>')
  const destination = resolve(out)
  const temp = mkdtempSync(join(tmpdir(), 'gigaedge-upstream-'))
  try {
    run('git', ['clone', '--depth', '1', '--branch', tag, source, temp])
    run('git', ['-C', temp, 'lfs', 'pull'])
    const commit = spawnSync('git', ['-C', temp, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (commit.status !== 0) throw new Error('unable to resolve upstream commit')
    const upstreamCommit = commit.stdout.trim()
    rmSync(join(temp, '.git'), { recursive: true, force: true })
    for (const entry of readdirSync(temp)) {
      if (entry === '.git' || entry === '.github' || entry === 'scripts') continue
      const from = join(temp, entry)
      const to = join(destination, entry)
      rmSync(to, { recursive: true, force: true })
      cpSync(from, to, { recursive: true })
    }
    stripLfsAttributes(destination)
    const manifestPath = join(destination, 'mirror-manifest.json')
    let manifest = { schemaVersion: 1 }
    if (existsSync(manifestPath)) {
      try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) } catch {}
    }
    manifest = {
      ...manifest,
      upstream: {
        repository: 'https://github.com/salute-developers/giga-edge-enhance',
        tag,
        commit: upstreamCommit
      },
      version: tag.replace(/^v/, ''),
      snapshotTag: `${tag}-atoll.1`,
      lfsMaterialized: true,
      notes: 'Packaging-only source mirror; no LFS pointers, no downloaded release archives.'
    }
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    return { destination, upstreamCommit, tag }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && process.argv[1].endsWith('import-upstream.mjs')) {
  const args = parseArgs()
  const result = importUpstream(args)
  console.log(`Imported upstream ${result.tag} (${result.upstreamCommit}) into ${result.destination}`)
}
