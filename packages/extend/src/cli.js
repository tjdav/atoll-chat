#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { ExtensionRegistry } from './registry.js'
import { validateExtensionShape } from './validate.js'
import { validateLink } from './validate-link.js'
import { buildVocabulary } from './vocab.js'

/**
 * Parses CLI arguments and runs the @atoll/extend vocabulary command.
 *
 * Usage:
 *   atoll-extend vocab --extensions ./src/extensions/index.js [--components ../ui/components] [--json] [--section=routes]
 *
 * @param {string[]} argv
 * @returns {Promise<string>}
 */
export async function runVocabCli(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.command && args.command !== 'vocab') {
    throw new Error(`Unknown command '${args.command}'. Supported commands: vocab`)
  }

  const registry = new ExtensionRegistry()
  if (args.extensions) {
    const modPath = pathToFileURL(resolve(process.cwd(), args.extensions)).href
    const mod = await import(modPath)
    const exts = mod.extensions ?? mod.default ?? []
    for (const ext of exts) {
      validateExtensionShape(ext)
      registry.add(ext)
    }
    validateLink(registry)
  }

  const componentsDir = args.components.map((dir) => resolve(process.cwd(), dir))
  const vocab = buildVocabulary(registry, { componentsDir })

  if (args.section) {
    if (!(args.section in vocab)) {
      throw new Error(`Unknown vocabulary section '${args.section}'. Available: ${Object.keys(vocab).join(', ')}`)
    }
    const subset = { [args.section]: vocab[args.section] }
    return args.json ? JSON.stringify(subset, null, 2) : formatHuman(subset)
  }

  return args.json ? JSON.stringify(vocab, null, 2) : formatHuman(vocab)
}

function parseArgs(argv) {
  const out = {
    command: null,
    extensions: null,
    components: [],
    json: false,
    section: null
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') {
      out.json = true
    } else if (arg.startsWith('--section=')) {
      out.section = arg.slice('--section='.length)
    } else if (arg === '--section' && argv[i + 1]) {
      out.section = argv[++i]
    } else if (arg.startsWith('--extensions=')) {
      out.extensions = arg.slice('--extensions='.length)
    } else if (arg === '--extensions' && argv[i + 1]) {
      out.extensions = argv[++i]
    } else if (arg.startsWith('--components=')) {
      out.components.push(arg.slice('--components='.length))
    } else if (arg === '--components' && argv[i + 1]) {
      out.components.push(argv[++i])
    } else if (!arg.startsWith('-') && !out.command) {
      out.command = arg
    }
  }

  return out
}

function formatHuman(vocab) {
  const lines = []
  for (const [section, value] of Object.entries(vocab)) {
    lines.push(`=== ${section} ===`)
    lines.push(JSON.stringify(value, null, 2))
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runVocabCli()
    .then((output) => {
      console.log(output)
    })
    .catch((err) => {
      console.error(err.message)
      process.exitCode = 1
    })
}
