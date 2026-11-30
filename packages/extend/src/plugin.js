import { definePlugin } from 'coralite'
import { fileURLToPath } from 'node:url'
import { ExtensionRegistry } from './registry.js'
import { validateExtensionShape } from './validate.js'
import { validateLink } from './validate-link.js'

/**
 * Coralite plugin factory for Atoll extensions.
 *
 * - Runs eager Phase 1 shape validation and Phase 2 cross-extension link validation at config load.
 * - Registers optional host & extension `.html` component paths via Coralite `server.components`.
 * - Passes a serializable `client.config.bootstrapModule` specifier into Coralite's client bundle
 *   so `client.context` dynamically loads `{ extensions, resolveServices, limits }` without
 *   closing over outer module state or hardcoding app paths.
 *
 * @param {object} [options]
 * @param {Array<object>} [options.extensions] - Array of normalized extension objects.
 * @param {string[]} [options.components] - Optional `.html` component file paths to register with Coralite.
 * @param {string} [options.bootstrapModule] - Client-importable module exporting `{ extensions, resolveServices, limits }`.
 * @param {'development'|'testing'|'production'} [options.mode] - Runtime validation mode.
 * @returns {object} Configured Coralite plugin instance.
 */
export default (options = {}) => {
  const extensions = options.extensions ?? []
  const components = Array.isArray(options.components) ? options.components : []
  const bootstrapModule = options.bootstrapModule ?? ''
  const mode = options.mode ?? (process.env.CORALITE_MODE || 'production')

  // Phase 1 and Phase 2 validation runs eagerly on factory call.
  const registry = new ExtensionRegistry()
  for (const ext of extensions) {
    validateExtensionShape(ext)
    registry.add(ext)
  }

  const { warnings } = validateLink(registry)
  if (warnings && warnings.length > 0) {
    for (const w of warnings) {
      console.warn(`[extensions] ${w}`)
    }
  }

  const pluginCallable = definePlugin({
    name: 'extensions',
    rootDir: process.cwd(),
    filePath: fileURLToPath(import.meta.url),

    server: {
      ...(components.length > 0 ? { components } : {}),
      context: (_pluginContext) => (_instanceContext) => {
        return {
          registry,
          get: (id) => registry.get(id),
          list: () => registry.list(),
          byRailOrder: () => registry.byRailOrder(),
          ownerOfRoute: (route) => registry.ownerOfRoute(route),
          resolveRoute: (route) => registry.resolveRoute(route),
          size: () => registry.size()
        }
      }
    },

    client: {
      config: {
        bootstrapModule: { type: String, default: '' },
        mode: { type: String, default: 'production' }
      },
      context: async (pluginContext) => {
        const { ExtensionRegistry: RegistryClass } = await import('./registry.js')
        const { ExtensionRuntime: RuntimeClass } = await import('./runtime.js')

        let exts = []
        let resolveServices = null
        let limits = {}

        const moduleSpec = pluginContext?.config?.bootstrapModule
        if (moduleSpec) {
          const mod = await import(/* @vite-ignore */ moduleSpec)
          exts = mod.extensions ?? []
          resolveServices = typeof mod.resolveServices === 'function' ? mod.resolveServices : null
          limits = mod.limits ?? {}
        } else if (typeof globalThis !== 'undefined' && Array.isArray(globalThis.__ATOLL_EXTENSIONS__)) {
          exts = globalThis.__ATOLL_EXTENSIONS__
        }

        const reg = new RegistryClass()
        for (const ext of exts) {
          reg.add(ext)
        }

        const runtimeMode = pluginContext?.config?.mode || 'production'
        let runtime = null
        let booted = false

        return (instanceContext) => {
          if (!runtime) {
            const services = resolveServices ? resolveServices(instanceContext) : {}
            runtime = new RuntimeClass({
              registry: reg,
              services,
              mode: runtimeMode,
              limits
            })
            if (!booted) {
              booted = true
              if (instanceContext?.command && typeof instanceContext.command.register === 'function') {
                runtime.registerCommands(instanceContext.command)
              }
              runtime.registerAll()
            }
          }

          return {
            registry: reg,
            runtime,
            get: (id) => reg.get(id),
            list: () => reg.list(),
            byRailOrder: () => reg.byRailOrder(),
            ownerOfRoute: (route) => reg.ownerOfRoute(route),
            resolveRoute: (route) => reg.resolveRoute(route),
            size: () => reg.size(),
            activate: (id, inv) => runtime.activate(id, inv),
            deactivate: (id) => runtime.deactivate(id),
            isActive: (id) => runtime.isActive(id),
            emit: (fromId, event, detail) => runtime.emit(fromId, event, detail),
            getSlotFillers: (slotKey, inv) => runtime.getSlotFillers(slotKey, inv),
            registerMount: (el, meta) => runtime.registerMount(el, meta),
            updateScope: (el, scope) => runtime.updateScope(el, scope),
            bindComponent: (opts) => runtime.bindComponent(opts),
            createCtxFor: (id, inv) => runtime.createCtxFor(id, inv)
          }
        }
      }
    }
  })

  return pluginCallable({ bootstrapModule, mode })
}
