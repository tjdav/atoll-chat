import { createCtx } from './ctx.js'
import { deriveSettingsCommandName } from './validate-link.js'

/**
 * Host runtime for Atoll extensions.
 *
 * Executes extension lifecycle hooks, directional event bus (emits/publicEvents/listens/triggers),
 * slot resolution, host-verified component binding, sandboxed session facades, and
 * command / derived-settings registration.
 */
export class ExtensionRuntime {
  #registry
  #services
  #mode
  #limits
  #onError

  #registered = false
  #active = new Map()          // extId -> { controller, invocation }
  #extensionStates = new Map() // extId -> object
  #storageUsage = new Map()    // extId -> Map<key, bytes>
  #mountRecords = new WeakMap()// element -> { extensionId, surface, slot, scope, scopeListeners }

  #emitsIndex = new Map()      // eventName -> { ownerIds: Set<string>, schema: object|null }
  #publicEventsIndex = new Map()// eventName -> Array<{ extId, schema, handler }>
  #listenersIndex = new Map()  // eventName -> Array<{ extId, kind, filter, handler }>
  #slotIndex = new Map()       // slotKey -> Array<{ extId, component, order, visible }>
  #heartbeats = new Map()      // sessionKey -> intervalId

  /**
   * @param {object} options
   * @param {import('./registry.js').ExtensionRegistry} options.registry
   * @param {object} [options.services] - Backing host services bag.
   * @param {'development'|'testing'|'production'} [options.mode]
   * @param {{ maxStorageBytes?: number, maxPreferenceValueBytes?: number }} [options.limits]
   * @param {(error: Error, meta: object) => void} [options.onError]
   */
  constructor({ registry, services = {}, mode = 'production', limits = {}, onError = null }) {
    if (!registry || typeof registry.list !== 'function') {
      throw new Error('ExtensionRuntime requires a valid ExtensionRegistry instance')
    }
    this.#registry = registry
    this.#services = services
    this.#mode = mode
    this.#limits = limits
    this.#onError = onError

    this.#buildIndexes()
  }

  get registry() {
    return this.#registry
  }

  #buildIndexes() {
    for (const ext of this.#registry.list()) {
      this.#extensionStates.set(ext.id, {})

      if (Array.isArray(ext.emits)) {
        for (const decl of ext.emits) {
          if (!this.#emitsIndex.has(decl.event)) {
            this.#emitsIndex.set(decl.event, { ownerIds: new Set(), schema: decl.schema ?? null })
          }
          const entry = this.#emitsIndex.get(decl.event)
          entry.ownerIds.add(ext.id)
          if (decl.schema) entry.schema = decl.schema
        }
      }

      if (Array.isArray(ext.publicEvents)) {
        for (const decl of ext.publicEvents) {
          if (!this.#publicEventsIndex.has(decl.event)) {
            this.#publicEventsIndex.set(decl.event, [])
          }
          this.#publicEventsIndex.get(decl.event).push({
            extId: ext.id,
            schema: decl.schema ?? null,
            handler: typeof decl.handler === 'function' ? decl.handler : null
          })
        }
      }

      if (Array.isArray(ext.listens)) {
        for (const listener of ext.listens) {
          if (!this.#listenersIndex.has(listener.event)) {
            this.#listenersIndex.set(listener.event, [])
          }
          this.#listenersIndex.get(listener.event).push({
            extId: ext.id,
            kind: 'listen',
            filter: null,
            handler: listener.handler
          })
        }
      }

      if (Array.isArray(ext.triggers)) {
        for (const trigger of ext.triggers) {
          if (!this.#listenersIndex.has(trigger.event)) {
            this.#listenersIndex.set(trigger.event, [])
          }
          this.#listenersIndex.get(trigger.event).push({
            extId: ext.id,
            kind: 'trigger',
            filter: typeof trigger.filter === 'function' ? trigger.filter : null,
            handler: typeof trigger.handler === 'function' ? trigger.handler : null
          })
        }
      }

      if (Array.isArray(ext.slots)) {
        for (const mount of ext.slots) {
          if (!this.#slotIndex.has(mount.slot)) {
            this.#slotIndex.set(mount.slot, [])
          }
          this.#slotIndex.get(mount.slot).push({
            extId: ext.id,
            component: mount.component,
            order: mount.order,
            visible: typeof mount.visible === 'function' ? mount.visible : null
          })
        }
      }
    }

    for (const fillers of this.#slotIndex.values()) {
      fillers.sort((a, b) => a.order - b.order || a.extId.localeCompare(b.extId))
    }
  }

  /**
   * Builds a fresh ExtensionCtx for an extension at an invocation point.
   *
   * @param {string} extensionId
   * @param {object} [invocation]
   * @returns {object}
   */
  createCtxFor(extensionId, invocation = {}) {
    const ext = this.#registry.get(extensionId)
    if (!ext) {
      throw new Error(`Unknown extension '${extensionId}'`)
    }
    const activeRecord = this.#active.get(extensionId)
    const signal = invocation.signal ?? activeRecord?.controller.signal ?? new AbortController().signal
    const state = this.#extensionStates.get(extensionId) ?? {}

    const sessionsFacade = Array.isArray(ext.sessions) && ext.sessions.length > 0
      ? this.#createSessionsFacade(ext, signal)
      : undefined

    const runtimeServices = {
      ...this.#services,
      state,
      signal,
      sessions: sessionsFacade,
      emit: (fromId, eventName, detail) => this.emit(fromId, eventName, detail)
    }

    return createCtx({
      extension: ext,
      services: runtimeServices,
      invocation: { ...invocation, signal },
      limits: this.#limits,
      storageUsage: this.#storageUsage
    })
  }

  /**
   * Runs onRegister(ctx) for every registered extension once.
   */
  async registerAll() {
    if (this.#registered) return
    this.#registered = true

    for (const ext of this.#registry.list()) {
      if (typeof ext.onRegister !== 'function') continue
      try {
        const ctx = this.createCtxFor(ext.id, { surface: null })
        await ext.onRegister(ctx)
      } catch (err) {
        this.#reportError(err, { phase: 'onRegister', extensionId: ext.id })
      }
    }
  }

  /**
   * Activates an extension and invokes its onActivate(ctx) hook with a fresh AbortSignal.
   *
   * @param {string} extensionId
   * @param {object} [invocation]
   */
  async activate(extensionId, invocation = {}) {
    const ext = this.#registry.get(extensionId)
    if (!ext) {
      throw new Error(`Cannot activate unknown extension '${extensionId}'`)
    }
    if (this.#active.has(extensionId)) {
      await this.deactivate(extensionId)
    }

    const controller = new AbortController()
    this.#active.set(extensionId, { controller, invocation })

    if (typeof ext.onActivate === 'function') {
      try {
        const ctx = this.createCtxFor(extensionId, { ...invocation, signal: controller.signal })
        await ext.onActivate(ctx)
      } catch (err) {
        this.#reportError(err, { phase: 'onActivate', extensionId })
      }
    }
  }

  /**
   * Deactivates an active extension, aborts its signal, and invokes onDeactivate(ctx).
   *
   * @param {string} extensionId
   */
  async deactivate(extensionId) {
    const record = this.#active.get(extensionId)
    if (!record) return

    this.#active.delete(extensionId)
    record.controller.abort()

    const ext = this.#registry.get(extensionId)
    if (ext && typeof ext.onDeactivate === 'function') {
      try {
        const ctx = this.createCtxFor(extensionId, { ...record.invocation, signal: record.controller.signal })
        await ext.onDeactivate(ctx)
      } catch (err) {
        this.#reportError(err, { phase: 'onDeactivate', extensionId })
      }
    }
  }

  /**
   * Returns true if the extension is currently active.
   *
   * @param {string} extensionId
   * @returns {boolean}
   */
  isActive(extensionId) {
    return this.#active.has(extensionId)
  }

  /**
   * Deactivates all active extensions and stops all session heartbeat timers.
   */
  async dispose() {
    for (const timer of this.#heartbeats.values()) {
      clearInterval(timer)
    }
    this.#heartbeats.clear()

    const activeIds = Array.from(this.#active.keys())
    for (const id of activeIds) {
      await this.deactivate(id)
    }
  }

  /**
   * Emits an event on the directional extension event bus.
   *
   * - `emits` events may only be emitted by their declaring extension.
   * - `publicEvents` may be emitted by any registered extension (invoking the owner's handler + listeners).
   * - Validates payload against declared flat schema (throws in dev/testing; warns and drops in prod).
   * - Delivers to all matching handlers asynchronously via Promise.allSettled.
   *
   * @param {string} fromExtId
   * @param {string} eventName
   * @param {object} [detail]
   * @returns {Promise<{ delivered: number, errors: Error[], dropped: boolean }>}
   */
  async emit(fromExtId, eventName, detail = {}) {
    if (!this.#registry.has(fromExtId)) {
      throw new Error(`Cannot emit event '${eventName}': unknown extension '${fromExtId}'.`)
    }

    const emitMeta = this.#emitsIndex.get(eventName)
    const publicProviders = this.#publicEventsIndex.get(eventName) ?? []

    const isOwnerEmitter = Boolean(emitMeta && emitMeta.ownerIds.has(fromExtId))
    const isPublicEvent = publicProviders.length > 0

    if (!isOwnerEmitter && !isPublicEvent) {
      throw new Error(
        `Extension '${fromExtId}' is not authorized to emit '${eventName}'. Declare it in 'emits' or target a host's 'publicEvents'.`
      )
    }

    // Determine schema to validate against
    const schema = emitMeta?.schema ?? publicProviders.find((p) => p.schema)?.schema ?? null
    if (schema) {
      const schemaError = validatePayloadAgainstSchema(eventName, detail, schema)
      if (schemaError) {
        if (this.#mode === 'development' || this.#mode === 'testing') {
          throw new Error(schemaError)
        }
        console.warn(`[extensions] ${schemaError}`)
        return { delivered: 0, errors: [], dropped: true }
      }
    }

    // Collect invocations
    const tasks = []

    for (const provider of publicProviders) {
      if (typeof provider.handler === 'function') {
        tasks.push({
          extId: provider.extId,
          phase: 'publicEvent',
          run: () => {
            const ctx = this.createCtxFor(provider.extId, { surface: null })
            return provider.handler(detail, ctx)
          }
        })
      }
    }

    const subscribers = this.#listenersIndex.get(eventName) ?? []
    for (const sub of subscribers) {
      if (typeof sub.handler !== 'function') continue
      tasks.push({
        extId: sub.extId,
        phase: sub.kind,
        run: () => {
          const ctx = this.createCtxFor(sub.extId, { surface: null })
          if (sub.filter && !sub.filter(detail, ctx)) {
            return undefined
          }
          return sub.handler(detail, ctx)
        }
      })
    }

    const results = await Promise.allSettled(tasks.map((t) => Promise.resolve().then(t.run)))
    const errors = []
    let delivered = 0

    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        delivered += 1
      } else {
        const err = res.reason instanceof Error ? res.reason : new Error(String(res.reason))
        errors.push(err)
        this.#reportError(err, { phase: tasks[idx].phase, event: eventName, extensionId: tasks[idx].extId })
      }
    })

    return { delivered, errors, dropped: false }
  }

  /**
   * Resolves sorted, visibility-filtered slot fillers for a declared slot key.
   *
   * @param {string} slotKey - e.g. 'chat.composerToolbar'
   * @param {object} [invocation]
   * @returns {Array<{ extensionId: string, component: string, order: number }>}
   */
  getSlotFillers(slotKey, invocation = {}) {
    const candidates = this.#slotIndex.get(slotKey) ?? []
    const visibleFillers = []

    for (const item of candidates) {
      if (item.visible) {
        try {
          const ctx = this.createCtxFor(item.extId, { ...invocation, surface: 'slot' })
          if (!item.visible(ctx)) continue
        } catch (err) {
          this.#reportError(err, { phase: 'slot.visible', slot: slotKey, extensionId: item.extId })
          continue
        }
      }
      visibleFillers.push({
        extensionId: item.extId,
        component: item.component,
        order: item.order
      })
    }

    return visibleFillers
  }

  /**
   * Host-only helper called by <surface-host> and <slot-host> before inserting a
   * dynamically created extension element into the DOM. Verifies tag ownership.
   *
   * @param {object} element - Custom element instance (must have tagName).
   * @param {object} meta
   * @param {string} meta.extensionId
   * @param {string} [meta.surface]
   * @param {string|null} [meta.slot]
   * @param {object|null} [meta.scope]
   * @returns {object} Mount record reference.
   */
  registerMount(element, { extensionId, surface = 'detail', slot = null, scope = null }) {
    if (!element || typeof element !== 'object') {
      throw new Error('registerMount requires a valid element object')
    }
    const tagName = element.tagName ?? element.localName ?? ''
    if (!this.#registry.ownsComponent(extensionId, tagName)) {
      throw new Error(
        `Privilege violation: component <${tagName.toLowerCase()}> is not owned by extension '${extensionId}'.`
      )
    }

    const record = {
      extensionId,
      tagName: tagName.toLowerCase(),
      surface,
      slot,
      scope,
      scopeListeners: new Set()
    }
    this.#mountRecords.set(element, record)

    if (element.dataset) {
      element.dataset.extensionId = extensionId
      element.dataset.surface = surface
      if (slot) element.dataset.slot = slot
    }

    return record
  }

  /**
   * Updates the scope on a previously mounted element and notifies onScopeChange listeners.
   *
   * @param {object} element
   * @param {object|null} nextScope
   */
  updateScope(element, nextScope) {
    const record = this.#mountRecords.get(element)
    if (!record) return
    record.scope = nextScope
    for (const cb of record.scopeListeners) {
      try {
        cb(nextScope)
      } catch (err) {
        this.#reportError(err, { phase: 'onScopeChange', extensionId: record.extensionId })
      }
    }
  }

  /**
   * Privilege-safe binding called by mounted custom elements inside their client() block.
   * Resolves the host-registered extension identity from the element reference and
   * verifies tag ownership so third-party components cannot spoof core.* IDs.
   *
   * @param {object} options
   * @param {object} options.root - Custom element root (or ShadowRoot with .host).
   * @param {AbortSignal} [options.signal]
   * @returns {object} Scoped ExtensionCtx.
   */
  bindComponent({ root, signal }) {
    const element = root?.host ?? root
    const record = element ? this.#mountRecords.get(element) : null
    if (!record) {
      throw new Error('bindComponent failed: element was not mounted by a trusted host (<surface-host> or <slot-host>).')
    }
    const tagName = (element.tagName ?? element.localName ?? '').toLowerCase()
    if (!this.#registry.ownsComponent(record.extensionId, tagName)) {
      throw new Error(
        `bindComponent privilege violation: <${tagName}> cannot bind as '${record.extensionId}'.`
      )
    }

    const onScopeChange = (callback) => {
      record.scopeListeners.add(callback)
      const unsub = () => record.scopeListeners.delete(callback)
      signal?.addEventListener('abort', unsub, { once: true })
      return unsub
    }

    return this.createCtxFor(record.extensionId, {
      surface: record.surface,
      scope: record.scope,
      signal,
      onScopeChange
    })
  }

  /**
   * Registers all extension declared commands and derived /<slug> settings commands
   * into the host command registry.
   *
   * @param {{ register: (cmd: object) => void }} commandRegistry
   */
  registerCommands(commandRegistry) {
    if (!commandRegistry || typeof commandRegistry.register !== 'function') {
      throw new Error('registerCommands requires a commandRegistry with a register() method')
    }

    for (const ext of this.#registry.list()) {
      // 1. Declared extension commands
      if (Array.isArray(ext.commands)) {
        for (const cmd of ext.commands) {
          commandRegistry.register({
            ...cmd,
            source: 'ext',
            extensionId: ext.id,
            handler: (args, invocation = {}) => {
              const ctx = this.createCtxFor(ext.id, invocation)
              return cmd.handler(ctx, args)
            }
          })
        }
      }

      // 2. Derived settings command (Client Spec §28.4)
      const visibleSettings = Array.isArray(ext.settings)
        ? ext.settings.filter((s) => !s.hidden)
        : []

      if (visibleSettings.length > 0) {
        const derivedName = deriveSettingsCommandName(ext.id)
        const settingByKey = new Map(visibleSettings.map((s) => [s.key, s]))

        commandRegistry.register({
          name: derivedName,
          description: `Manage ${ext.label ?? ext.id} settings`,
          source: 'ext',
          extensionId: ext.id,
          subcommands: ['get', 'set', 'reset'],
          args: [],
          handler: async (rawArgs, invocation = {}) => {
            const ctx = this.createCtxFor(ext.id, invocation)
            const tokens = Array.isArray(rawArgs)
              ? rawArgs
              : typeof rawArgs === 'string' && rawArgs.trim()
                ? rawArgs.trim().split(/\s+/)
                : []

            const [action, key, ...rest] = tokens

            if (!action) {
              const lines = []
              for (const s of visibleSettings) {
                const val = await ctx.preferences.get(s.key)
                const display = s.type === 'secret'
                  ? (val ? 'Set' : 'Not set')
                  : String(val ?? s.default ?? '(unset)')
                lines.push(`${s.key}: ${display}`)
              }
              return { type: 'local_message', content: lines.join('\n') }
            }

            if (action === 'get') {
              const decl = settingByKey.get(key)
              if (!decl) return { type: 'local_message', content: `Unknown setting '${key ?? ''}'.` }
              const val = await ctx.preferences.get(decl.key)
              const display = decl.type === 'secret'
                ? (val ? 'Set' : 'Not set')
                : String(val ?? decl.default ?? '(unset)')
              return { type: 'local_message', content: `${decl.key}: ${display}` }
            }

            if (action === 'set') {
              const decl = settingByKey.get(key)
              if (!decl) return { type: 'local_message', content: `Unknown setting '${key ?? ''}'.` }
              const rawVal = rest.join(' ')
              const coerced = coerceSettingValue(decl, rawVal)
              await ctx.preferences.set(decl.key, coerced)
              return {
                type: 'local_message',
                content: decl.type === 'secret'
                  ? `Updated secret '${decl.key}'.`
                  : `Set ${decl.key} = ${String(coerced)}`
              }
            }

            if (action === 'reset') {
              if (key) {
                const decl = settingByKey.get(key)
                if (!decl) return { type: 'local_message', content: `Unknown setting '${key}'.` }
                await ctx.preferences.delete(decl.key)
                return { type: 'local_message', content: `Reset ${decl.key} to default.` }
              }
              for (const s of visibleSettings) {
                await ctx.preferences.delete(s.key)
              }
              return { type: 'local_message', content: `Reset all ${derivedName} settings to defaults.` }
            }

            return { type: 'local_message', content: `Usage: /${derivedName} [get <key> | set <key> <value> | reset [key]]` }
          }
        })
      }
    }
  }

  /**
   * Builds a sandboxed, schema-validated ctx.sessions facade for an extension declaring sessions[].
   */
  #createSessionsFacade(ext, signal) {
    const byType = new Map(ext.sessions.map((s) => [s.type, s]))
    const transport = this.#services.sessionTransport ?? this.#services.corePlugins?.session ?? null

    const requireTransport = (method) => {
      if (!transport || typeof transport[method] !== 'function') {
        throw new Error(`ctx.sessions.${method} is not available. The session transport is not registered.`)
      }
    }

    const requireDecl = (type) => {
      const decl = byType.get(type)
      if (!decl) {
        throw new Error(`Extension '${ext.id}' did not declare session type '${type}'.`)
      }
      return decl
    }

    return {
      list: async (roomId) => {
        requireTransport('list')
        const all = await transport.list(roomId)
        return Array.isArray(all) ? all.filter((s) => byType.has(s.type)) : []
      },

      create: async (roomId, type, metadata = {}) => {
        const decl = requireDecl(type)
        requireTransport('create')
        if (decl.metadata) {
          const err = validatePayloadAgainstSchema(`session:${type}:metadata`, metadata, decl.metadata)
          if (err) throw new Error(err)
        }
        return transport.create(roomId, {
          type,
          extensionId: ext.id,
          maxParticipants: decl.maxParticipants,
          maxPerRoom: decl.maxPerRoom,
          heartbeatInterval: decl.heartbeatInterval,
          metadata
        })
      },

      join: async (roomId, sessionId, type) => {
        const decl = requireDecl(type)
        requireTransport('join')
        const result = await transport.join(roomId, sessionId)
        if (typeof transport.heartbeat === 'function' && decl.heartbeatInterval > 0) {
          const hbKey = `${ext.id}:${roomId}:${sessionId}`
          if (this.#heartbeats.has(hbKey)) clearInterval(this.#heartbeats.get(hbKey))
          const timer = setInterval(() => {
            Promise.resolve(transport.heartbeat(roomId, sessionId)).catch((err) => {
              this.#reportError(err, { phase: 'session.heartbeat', extensionId: ext.id, sessionId })
            })
          }, decl.heartbeatInterval * 1000)
          this.#heartbeats.set(hbKey, timer)
          signal?.addEventListener('abort', () => {
            clearInterval(timer)
            this.#heartbeats.delete(hbKey)
          }, { once: true })
        }
        return result
      },

      leave: async (roomId, sessionId) => {
        requireTransport('leave')
        const hbKey = `${ext.id}:${roomId}:${sessionId}`
        if (this.#heartbeats.has(hbKey)) {
          clearInterval(this.#heartbeats.get(hbKey))
          this.#heartbeats.delete(hbKey)
        }
        return transport.leave(roomId, sessionId)
      },

      sendSignal: async (roomId, sessionId, type, signalType, payload = {}) => {
        const decl = requireDecl(type)
        requireTransport('sendSignal')
        if (decl.signaling && decl.signaling[signalType]) {
          const err = validatePayloadAgainstSchema(
            `session:${type}:signal:${signalType}`,
            payload,
            decl.signaling[signalType]
          )
          if (err) throw new Error(err)
        }
        return transport.sendSignal(roomId, sessionId, { signalType, payload })
      },

      onSignal: (roomId, sessionId, callback) => {
        requireTransport('onSignal')
        return transport.onSignal(roomId, sessionId, callback, signal)
      },

      onRosterChange: (roomId, sessionId, callback) => {
        requireTransport('onRosterChange')
        return transport.onRosterChange(roomId, sessionId, callback, signal)
      }
    }
  }

  #reportError(err, meta) {
    if (typeof this.#onError === 'function') {
      this.#onError(err, meta)
    } else {
      console.error(`[extensions:${meta.phase}] (${meta.extensionId ?? 'host'})`, err)
    }
  }
}

/**
 * Validates a flat payload object against an extension schema declaration.
 * Returns null if valid, or a descriptive error string if invalid.
 *
 * @param {string} contextName
 * @param {unknown} payload
 * @param {Record<string, string>} schema
 * @returns {string | null}
 */
export function validatePayloadAgainstSchema(contextName, payload, schema) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return `Payload for '${contextName}' must be a plain object.`
  }

  for (const [key, spec] of Object.entries(schema)) {
    const val = payload[key]
    const optional = spec.endsWith('?')
    const baseSpec = optional ? spec.slice(0, -1) : spec

    if (val === undefined || val === null) {
      if (optional) continue
      return `Payload for '${contextName}' is missing required field '${key}' (expected ${spec}).`
    }

    if (baseSpec.includes('|')) {
      const allowed = baseSpec.split('|')
      if (typeof val !== 'string' || !allowed.includes(val)) {
        return `Payload for '${contextName}'.${key} expected one of [${allowed.join(', ')}], received '${String(val)}'.`
      }
    } else if (typeof val !== baseSpec) {
      return `Payload for '${contextName}'.${key} expected ${baseSpec}, received ${typeof val}.`
    }
  }

  return null
}

function coerceSettingValue(decl, raw) {
  if (decl.type === 'number' || decl.type === 'duration') {
    const num = Number(raw)
    if (!Number.isFinite(num)) throw new Error(`Setting '${decl.key}' expects a number.`)
    return num
  }
  if (decl.type === 'boolean') {
    const lower = raw.toLowerCase()
    if (lower === 'true' || lower === 'yes' || lower === '1') return true
    if (lower === 'false' || lower === 'no' || lower === '0') return false
    throw new Error(`Setting '${decl.key}' expects a boolean (true/false).`)
  }
  if (decl.type === 'select') {
    if (Array.isArray(decl.options) && !decl.options.includes(raw)) {
      throw new Error(`Setting '${decl.key}' must be one of: ${decl.options.join(', ')}.`)
    }
    return raw
  }
  if (decl.type === 'multiselect') {
    const items = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : []
    if (Array.isArray(decl.options)) {
      for (const item of items) {
        if (!decl.options.includes(item)) {
          throw new Error(`Setting '${decl.key}' value '${item}' must be one of: ${decl.options.join(', ')}.`)
        }
      }
    }
    return items
  }
  return raw
}
