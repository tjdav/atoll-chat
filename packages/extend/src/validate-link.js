import {
  CORE_COMMANDS,
  RESERVED_KEY_LEADING_CHAR,
  RESERVED_PREFERENCE_KEYS,
  RESERVED_PREFERENCE_PREFIXES
} from './constants.js'

/**
 * Derives the default slash command name for an extension's declarative settings.
 *
 * @param {string} extensionId
 * @returns {string}
 */
export function deriveSettingsCommandName(extensionId) {
  return extensionId.split('.').pop()
}

/**
 * Executes Phase 2 cross-extension link validation over a fully populated ExtensionRegistry.
 *
 * Checks cross-extension rules (routes across list/detail/overlays, slots, events,
 * commands + derived settings commands, triggers, settings, sessions) and returns
 * warnings or throws a plain Error on validation failure.
 *
 * @param {import('./registry.js').ExtensionRegistry} registry
 * @returns {{ warnings: string[] }}
 */
export function validateLink(registry) {
  if (!registry || typeof registry.list !== 'function') {
    throw new Error('validateLink requires a valid ExtensionRegistry instance')
  }

  const extensions = registry.list()
  const errors = []
  const warnings = []

  // 1. Unified route map: route -> { extId, kind: 'detail' | 'list' | 'overlay' }
  const routes = new Map()

  const claimRoute = (route, extId, kind) => {
    if (!route) return
    if (routes.has(route)) {
      const prev = routes.get(route)
      errors.push(
        `Route collision: route '${route}' is declared as ${prev.kind} route by '${prev.extId}' and ${kind} route by '${extId}'. Use distinct route names.`
      )
    } else {
      routes.set(route, { extId, kind })
    }
  }

  // 2. Declared slot map: hostShortId.slotName -> { hostId, multiple, declaredAt }
  const declaredSlots = new Map()

  // 3. Event declarations: eventName -> { emitters: Set<extId>, publicProviders: Set<extId>, listeners: Set<extId>, schemas: Map<extId, schemaObj> }
  const events = new Map()

  const ensureEvent = (eventName) => {
    if (!events.has(eventName)) {
      events.set(eventName, {
        emitters: new Set(),
        publicProviders: new Set(),
        listeners: new Set(),
        schemas: new Map()
      })
    }
    return events.get(eventName)
  }

  const trackEventDecl = (extId, eventName, schema, isPublic) => {
    const entry = ensureEvent(eventName)
    entry.emitters.add(extId)
    if (isPublic) entry.publicProviders.add(extId)
    if (schema) {
      entry.schemas.set(extId, schema)
    }
  }

  // 4. Session types: (extId, type) -> true
  const sessionTypes = new Map()

  // 5. Commands (explicit + derived settings commands): cmdName -> { extId, kind }
  const commands = new Map()

  const claimCommand = (name, extId, kind) => {
    if (CORE_COMMANDS.includes(name)) {
      errors.push(`Command collision: ${kind} command '${name}' from '${extId}' collides with a core command.`)
      return
    }
    if (commands.has(name)) {
      const prev = commands.get(name)
      errors.push(
        `Command collision: command '${name}' is claimed by '${prev.extId}' (${prev.kind}) and '${extId}' (${kind}).`
      )
    } else {
      commands.set(name, { extId, kind })
    }
  }

  // Populate maps & validate per-extension link rules
  for (const ext of extensions) {
    const hostShortId = ext.id.split('.').pop()

    // 1. Routes (detail, list, overlays)
    if (ext.detail?.route) claimRoute(ext.detail.route, ext.id, 'detail')
    if (ext.list?.route) claimRoute(ext.list.route, ext.id, 'list')
    if (Array.isArray(ext.overlays)) {
      for (const overlay of ext.overlays) {
        if (overlay?.route) claimRoute(overlay.route, ext.id, 'overlay')
      }
    }

    // 2. Declared slots
    const recordDeclaredSlots = (slotObj, declaredAt) => {
      if (!slotObj || typeof slotObj !== 'object') return
      for (const [slotName, slotConfig] of Object.entries(slotObj)) {
        const fullKey = `${hostShortId}.${slotName}`
        const multiple = slotConfig && typeof slotConfig === 'object' ? (slotConfig.multiple !== false) : true
        declaredSlots.set(fullKey, { hostId: ext.id, multiple, declaredAt })
      }
    }
    if (ext.detail?.slots) recordDeclaredSlots(ext.detail.slots, 'detail')
    if (ext.list?.slots) recordDeclaredSlots(ext.list.slots, 'list')
    if (Array.isArray(ext.overlays)) {
      for (const overlay of ext.overlays) {
        if (overlay?.slots) recordDeclaredSlots(overlay.slots, `overlay:${overlay.route}`)
      }
    }

    // 3. Events (emits, publicEvents, listens, triggers)
    if (Array.isArray(ext.emits)) {
      ext.emits.forEach((e) => trackEventDecl(ext.id, e.event, e.schema, false))
    }
    if (Array.isArray(ext.publicEvents)) {
      ext.publicEvents.forEach((e) => trackEventDecl(ext.id, e.event, e.schema, true))
    }
    if (Array.isArray(ext.listens)) {
      ext.listens.forEach((l) => {
        ensureEvent(l.event).listeners.add(ext.id)
      })
    }
    if (Array.isArray(ext.triggers)) {
      ext.triggers.forEach((t) => {
        ensureEvent(t.event).listeners.add(ext.id)
      })
    }

    // 4. Session types
    if (Array.isArray(ext.sessions)) {
      ext.sessions.forEach((s) => {
        const key = `${ext.id}:${s.type}`
        if (sessionTypes.has(key)) {
          errors.push(`Duplicate session type '${s.type}' declared in extension '${ext.id}'. Session types must be unique within an extension.`)
        } else {
          sessionTypes.set(key, true)
        }
      })
    }

    // 5. Explicit commands
    if (Array.isArray(ext.commands)) {
      for (const cmd of ext.commands) {
        claimCommand(cmd.name, ext.id, 'declared')
      }
    }

    // 6. Settings reserved keys & derived settings command
    if (Array.isArray(ext.settings) && ext.settings.length > 0) {
      let hasVisibleSettings = false
      for (const s of ext.settings) {
        if (s.key.startsWith(RESERVED_KEY_LEADING_CHAR)) {
          errors.push(`Extension '${ext.id}' declares setting key '${s.key}' starting with reserved '${RESERVED_KEY_LEADING_CHAR}'.`)
        }
        if (RESERVED_PREFERENCE_KEYS.includes(s.key)) {
          errors.push(`Extension '${ext.id}' declares reserved setting key '${s.key}'. Use a non-reserved key.`)
        }
        for (const pfx of RESERVED_PREFERENCE_PREFIXES) {
          if (s.key.startsWith(pfx)) {
            errors.push(`Extension '${ext.id}' declares setting key '${s.key}' with reserved prefix '${pfx}'.`)
          }
        }
        if (!s.hidden) hasVisibleSettings = true
      }
      if (hasVisibleSettings) {
        const derivedName = deriveSettingsCommandName(ext.id)
        claimCommand(derivedName, ext.id, 'derived-settings')
      }
    }
  }

  // Slot mounts validation & graph
  const slotMountsBySlot = new Map() // slotKey -> Array<{ extId, component, order }>
  const slotMountGraph = new Map()   // mountedExtId -> Set<hostExtId>

  for (const ext of extensions) {
    if (!Array.isArray(ext.slots)) continue
    for (const mount of ext.slots) {
      const targetSlotKey = mount.slot
      if (!declaredSlots.has(targetSlotKey)) {
        errors.push(`Extension '${ext.id}' mounts slot '${targetSlotKey}', which is not declared by any registered host extension. Register the host extension or remove the slot mount.`)
        continue
      }

      if (!slotMountsBySlot.has(targetSlotKey)) {
        slotMountsBySlot.set(targetSlotKey, [])
      }
      slotMountsBySlot.get(targetSlotKey).push({ extId: ext.id, component: mount.component, order: mount.order })

      const hostId = declaredSlots.get(targetSlotKey).hostId
      if (!slotMountGraph.has(ext.id)) {
        slotMountGraph.set(ext.id, new Set())
      }
      slotMountGraph.get(ext.id).add(hostId)
    }
  }

  // Check multiple = false non-multiple fillers
  for (const [slotKey, fillers] of slotMountsBySlot.entries()) {
    const slotMeta = declaredSlots.get(slotKey)
    if (slotMeta && !slotMeta.multiple && fillers.length > 1) {
      const fillerIds = fillers.map((f) => f.extId).join(', ')
      errors.push(`Slot '${slotKey}' declared by '${slotMeta.hostId}' specifies multiple: false, but is mounted by multiple extensions (${fillerIds}). Only one extension may mount a non-multiple slot.`)
    }
  }

  // Circular slot mounts detection (A mounts B's slot, B mounts A's slot)
  for (const [extA, hostsOfA] of slotMountGraph.entries()) {
    for (const extB of hostsOfA) {
      if (extA !== extB && slotMountGraph.has(extB) && slotMountGraph.get(extB).has(extA)) {
        errors.push(`Circular slot mount detected between '${extA}' and '${extB}'. Break the circular dependency.`)
      }
    }
  }

  // Unmatched listeners/triggers & event schema matching
  for (const [eventName, meta] of events.entries()) {
    if (meta.listeners.size > 0 && meta.emitters.size === 0) {
      const listenerList = Array.from(meta.listeners).join(', ')
      errors.push(`Unmatched event listener: event '${eventName}' is listened to by (${listenerList}) but never emitted or declared as publicEvent by any registered extension. Register an emitter extension or remove the listener.`)
    }

    // Event schema consistency check
    if (meta.schemas.size > 1) {
      const schemasList = Array.from(meta.schemas.entries())
      const [firstExt, firstSchema] = schemasList[0]
      for (let i = 1; i < schemasList.length; i++) {
        const [otherExt, otherSchema] = schemasList[i]
        if (!areSchemasEqual(firstSchema, otherSchema)) {
          errors.push(`Mismatched event schema for event '${eventName}': declared differently by '${firstExt}' (${JSON.stringify(firstSchema)}) and '${otherExt}' (${JSON.stringify(otherSchema)}). Align the event schemas.`)
        }
      }
    }
  }

  // Warnings checks
  // 1. Rail order collisions
  const railOrders = new Map()
  for (const ext of extensions) {
    if (ext.rail && typeof ext.rail.order === 'number') {
      const order = ext.rail.order
      if (railOrders.has(order)) {
        warnings.push(`Rail order collision: extensions '${railOrders.get(order)}' and '${ext.id}' share rail order ${order}.`)
      } else {
        railOrders.set(order, ext.id)
      }
    }
  }

  // 2. Duplicate action icons in overflow
  const actionIconsBySurface = new Map()
  for (const ext of extensions) {
    const checkActions = (actions, surfaceName) => {
      if (!Array.isArray(actions)) return
      if (!actionIconsBySurface.has(surfaceName)) {
        actionIconsBySurface.set(surfaceName, new Map())
      }
      const map = actionIconsBySurface.get(surfaceName)
      for (const act of actions) {
        if (act && act.icon && typeof act.icon.name === 'string') {
          const icon = act.icon.name
          if (map.has(icon)) {
            warnings.push(`Duplicate action icon '${icon}' in surface '${surfaceName}' declared by '${map.get(icon)}' and '${ext.id}'.`)
          } else {
            map.set(icon, ext.id)
          }
        }
      }
    }
    if (ext.detail) checkActions(ext.detail.actions, 'detail')
    if (ext.list) checkActions(ext.list.actions, 'list')
  }

  // 3. Scope key type inconsistency
  const scopeKeys = new Map()
  for (const ext of extensions) {
    const checkScope = (scopeObj) => {
      if (!scopeObj || typeof scopeObj !== 'object') return
      for (const [sKey, sVal] of Object.entries(scopeObj)) {
        const typeStr = typeof sVal === 'object' && sVal !== null ? (sVal.type ?? typeof sVal) : typeof sVal
        if (scopeKeys.has(sKey)) {
          const prev = scopeKeys.get(sKey)
          if (prev.type !== typeStr) {
            warnings.push(`Scope key type inconsistency: scope key '${sKey}' declared as '${prev.type}' by '${prev.extId}' and '${typeStr}' by '${ext.id}'.`)
          }
        } else {
          scopeKeys.set(sKey, { extId: ext.id, type: typeStr })
        }
      }
    }
    if (ext.detail) checkScope(ext.detail.scope)
    if (ext.list) checkScope(ext.list.scope)
    if (Array.isArray(ext.overlays)) {
      for (const overlay of ext.overlays) checkScope(overlay.scope)
    }
  }

  if (errors.length > 0) {
    throw new Error(`Extension Link Validation Failed:\n- ${errors.join('\n- ')}`)
  }

  return { warnings }
}

/**
 * Checks two schema objects for structural equality.
 */
function areSchemasEqual(schemaA, schemaB) {
  if (schemaA === schemaB) return true
  if (!schemaA || !schemaB) return false
  const keysA = Object.keys(schemaA).sort()
  const keysB = Object.keys(schemaB).sort()
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false
    if (schemaA[keysA[i]] !== schemaB[keysB[i]]) return false
  }
  return true
}
