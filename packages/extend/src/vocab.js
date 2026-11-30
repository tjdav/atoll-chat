import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  CORE_COMMANDS,
  PERMISSIONS,
  PLATFORMS,
  RESERVED_PREFERENCE_KEYS,
  RESERVED_PREFERENCE_PREFIXES,
  RESERVED_ROUTES,
  RESERVED_SLOTS,
  RUNTIMES,
  SETTING_TYPES,
  SURFACES
} from './constants.js'
import { deriveSettingsCommandName } from './validate-link.js'

/**
 * Aggregates a vocabulary metadata object over a populated ExtensionRegistry.
 *
 * @param {import('./registry.js').ExtensionRegistry} registry
 * @param {object} [options]
 * @param {string|string[]} [options.componentsDir] - Path(s) to component directories.
 * @param {string[]} [options.icons] - Array of icon names.
 * @returns {object} Vocabulary aggregation.
 */
export function buildVocabulary(registry, options = {}) {
  const extensions = registry && typeof registry.list === 'function' ? registry.list() : []
  const componentsDirs = Array.isArray(options.componentsDir)
    ? options.componentsDir
    : options.componentsDir
      ? [options.componentsDir]
      : []
  const icons = Array.isArray(options.icons) ? [...options.icons].sort() : []

  // 1. Components scan
  const componentSet = new Set()
  for (const dir of componentsDirs) {
    for (const tag of scanComponentTemplates(dir)) componentSet.add(tag)
  }
  const components = Array.from(componentSet).sort()

  // 2. Slots map
  const slots = {}
  for (const ext of extensions) {
    const recordDeclaredSlots = (slotObj, declaredAt) => {
      if (!slotObj || typeof slotObj !== 'object') return
      for (const [slotName, slotConfig] of Object.entries(slotObj)) {
        if (!slots[ext.id]) slots[ext.id] = {}
        const multiple = slotConfig && typeof slotConfig === 'object' ? (slotConfig.multiple !== false) : true
        slots[ext.id][slotName] = {
          multiple,
          declaredAt,
          fillers: []
        }
      }
    }
    if (ext.detail?.slots) recordDeclaredSlots(ext.detail.slots, 'detail')
    if (ext.list?.slots) recordDeclaredSlots(ext.list.slots, 'list')
    if (Array.isArray(ext.overlays)) {
      for (const overlay of ext.overlays) {
        if (overlay?.slots) recordDeclaredSlots(overlay.slots, `overlay:${overlay.route}`)
      }
    }
  }

  for (const ext of extensions) {
    if (!Array.isArray(ext.slots)) continue
    for (const mount of ext.slots) {
      if (!mount || typeof mount.slot !== 'string') continue
      const firstDot = mount.slot.indexOf('.')
      if (firstDot === -1) continue
      const hostShortId = mount.slot.slice(0, firstDot)
      const slotName = mount.slot.slice(firstDot + 1)
      const hostExt = extensions.find((e) => e.id.split('.').pop() === hostShortId)
      if (hostExt && slots[hostExt.id] && slots[hostExt.id][slotName]) {
        slots[hostExt.id][slotName].fillers.push({
          extensionId: ext.id,
          component: mount.component,
          order: mount.order
        })
      }
    }
  }

  for (const hostId of Object.keys(slots)) {
    for (const slotName of Object.keys(slots[hostId])) {
      slots[hostId][slotName].fillers.sort((a, b) => a.order - b.order || a.extensionId.localeCompare(b.extensionId))
    }
  }

  // 3. Events map
  const events = {}
  const ensureEvent = (name) => {
    if (!events[name]) {
      events[name] = { schema: {}, emitters: [], receivers: [], listeners: [], triggers: [] }
    }
    return events[name]
  }
  for (const ext of extensions) {
    if (Array.isArray(ext.emits)) {
      for (const e of ext.emits) {
        if (!e || typeof e.event !== 'string') continue
        const entry = ensureEvent(e.event)
        if (!entry.emitters.includes(ext.id)) entry.emitters.push(ext.id)
        if (e.schema && typeof e.schema === 'object') Object.assign(entry.schema, e.schema)
      }
    }
    if (Array.isArray(ext.publicEvents)) {
      for (const e of ext.publicEvents) {
        if (!e || typeof e.event !== 'string') continue
        const entry = ensureEvent(e.event)
        if (!entry.emitters.includes(ext.id)) entry.emitters.push(ext.id)
        if (!entry.receivers.includes(ext.id)) entry.receivers.push(ext.id)
        if (e.schema && typeof e.schema === 'object') Object.assign(entry.schema, e.schema)
      }
    }
    if (Array.isArray(ext.listens)) {
      for (const l of ext.listens) {
        if (!l || typeof l.event !== 'string') continue
        const entry = ensureEvent(l.event)
        if (!entry.listeners.includes(ext.id)) entry.listeners.push(ext.id)
      }
    }
    if (Array.isArray(ext.triggers)) {
      for (const t of ext.triggers) {
        if (!t || typeof t.event !== 'string') continue
        const entry = ensureEvent(t.event)
        if (!entry.triggers.includes(ext.id)) entry.triggers.push(ext.id)
      }
    }
  }

  for (const eventName of Object.keys(events)) {
    events[eventName].emitters.sort()
    events[eventName].receivers.sort()
    events[eventName].listeners.sort()
    events[eventName].triggers.sort()
  }

  // 4. Routes (details, lists, overlays)
  const details = []
  const lists = []
  const overlays = []
  for (const ext of extensions) {
    if (ext.detail?.route) {
      details.push({ route: ext.detail.route, extensionId: ext.id, component: ext.detail.component })
    }
    if (ext.list?.route) {
      lists.push({ route: ext.list.route, extensionId: ext.id, component: ext.list.component })
    }
    if (Array.isArray(ext.overlays)) {
      for (const o of ext.overlays) {
        if (o?.route) {
          overlays.push({ route: o.route, extensionId: ext.id, component: o.component })
        }
      }
    }
  }
  details.sort((a, b) => a.route.localeCompare(b.route) || a.extensionId.localeCompare(b.extensionId))
  lists.sort((a, b) => a.route.localeCompare(b.route) || a.extensionId.localeCompare(b.extensionId))
  overlays.sort((a, b) => a.route.localeCompare(b.route) || a.extensionId.localeCompare(b.extensionId))

  // 5. Sessions
  const sessions = []
  for (const ext of extensions) {
    if (Array.isArray(ext.sessions)) {
      for (const s of ext.sessions) {
        sessions.push({
          extensionId: ext.id,
          type: s.type,
          maxParticipants: s.maxParticipants,
          maxPerRoom: s.maxPerRoom,
          heartbeatInterval: s.heartbeatInterval
        })
      }
    }
  }
  sessions.sort((a, b) => a.extensionId.localeCompare(b.extensionId) || a.type.localeCompare(b.type))

  // 6. Commands (declared + derived settings commands)
  const commands = []
  for (const ext of extensions) {
    if (Array.isArray(ext.commands)) {
      for (const cmd of ext.commands) {
        commands.push({
          extensionId: ext.id,
          name: cmd.name,
          description: cmd.description ?? '',
          kind: 'declared',
          args: Array.isArray(cmd.args) ? cmd.args : []
        })
      }
    }
    const visibleSettings = Array.isArray(ext.settings) ? ext.settings.filter((s) => !s.hidden) : []
    if (visibleSettings.length > 0) {
      commands.push({
        extensionId: ext.id,
        name: deriveSettingsCommandName(ext.id),
        description: `Manage ${ext.label ?? ext.id} settings`,
        kind: 'derived-settings',
        subcommands: ['get', 'set', 'reset']
      })
    }
  }
  commands.sort((a, b) => a.name.localeCompare(b.name) || a.extensionId.localeCompare(b.extensionId))

  // 7. Settings
  const settings = []
  for (const ext of extensions) {
    if (Array.isArray(ext.settings)) {
      for (const s of ext.settings) {
        settings.push({
          extensionId: ext.id,
          key: s.key,
          type: s.type,
          scope: s.scope ?? 'user',
          hidden: Boolean(s.hidden),
          label: s.label ?? null
        })
      }
    }
  }
  settings.sort((a, b) => a.extensionId.localeCompare(b.extensionId) || a.key.localeCompare(b.key))

  // 8. Triggers
  const triggers = []
  for (const ext of extensions) {
    if (Array.isArray(ext.triggers)) {
      for (const t of ext.triggers) {
        triggers.push({
          extensionId: ext.id,
          id: t.id,
          event: t.event
        })
      }
    }
  }
  triggers.sort((a, b) => a.extensionId.localeCompare(b.extensionId) || a.id.localeCompare(b.id))

  // 9. Permissions & Domains
  const permissionsSet = new Set()
  const domainsSet = new Set()
  for (const ext of extensions) {
    if (Array.isArray(ext.permissions)) {
      for (const p of ext.permissions) permissionsSet.add(p)
    }
    if (Array.isArray(ext.domains)) {
      for (const d of ext.domains) domainsSet.add(d)
    }
  }
  const permissions = Array.from(permissionsSet).sort()
  const domains = Array.from(domainsSet).sort()

  // 10. Reserved
  const reserved = {
    routes: [...RESERVED_ROUTES].sort(),
    preferenceKeys: [...RESERVED_PREFERENCE_KEYS].sort(),
    preferencePrefixes: [...RESERVED_PREFERENCE_PREFIXES].sort(),
    slots: [...RESERVED_SLOTS].sort(),
    coreCommands: [...CORE_COMMANDS].sort()
  }

  return {
    components,
    slots,
    events,
    routes: { details, lists, overlays },
    sessions,
    commands,
    settings,
    triggers,
    permissions,
    domains,
    settingTypes: [...SETTING_TYPES],
    icons,
    platforms: [...PLATFORMS].sort(),
    runtimes: [...RUNTIMES].sort(),
    surfaces: [...SURFACES].sort(),
    reserved
  }
}

/**
 * Scans componentsDir recursively for HTML files and extracts `<template id="...">` values.
 */
function scanComponentTemplates(dir) {
  const templates = new Set()
  const TEMPLATE_ID_PATTERN = /<template\s+[^>]*id=["']([^"']+)["']/g

  function walk(currentDir) {
    let entries
    try {
      entries = readdirSync(currentDir)
    } catch {
      return
    }
    for (const entry of entries) {
      const fullPath = join(currentDir, entry)
      try {
        const stat = statSync(fullPath)
        if (stat.isDirectory()) {
          walk(fullPath)
        } else if (stat.isFile() && fullPath.endsWith('.html')) {
          const content = readFileSync(fullPath, 'utf-8')
          let match
          while ((match = TEMPLATE_ID_PATTERN.exec(content)) !== null) {
            templates.add(match[1])
          }
        }
      } catch {
        // Skip unreadable files/dirs
      }
    }
  }

  walk(dir)
  return Array.from(templates).sort()
}
