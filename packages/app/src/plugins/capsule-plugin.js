import { definePlugin } from 'coralite'

/** Extensions, final canonical position — Capsule generated UI validation/mount bridge. */
export default definePlugin({
  name: 'capsule',
  server: { context: (_pluginContext) => (_instanceContext) => ({ validate: () => ({ valid: false }) }) },
  client: {
    context: async () => {
      const host = await import('../lib/bot/capsule-host.js')
      const surfaceState = await import('../lib/bot/surface-state.js')
      const surfaceLayout = await import('../lib/bot/surface-layout.js')
      const bridge = await import('../lib/bot/capsule-bridge.js')
      const { createBotApi } = await import('../lib/bot/api.js')
      const manifestCache = new Map()
      return (instanceContext) => {
        const api = createBotApi()
        const enabled = async () => {
          try {
            const capabilities = await instanceContext?.capabilities?.get?.() ?? {}
            return Boolean(capabilities.bots_enabled && capabilities.capsules_enabled)
          } catch { return false }
        }
        const createSurfaceStateCache = (options = {}) => surfaceState.createSurfaceStateCache({
          repo: options.repo ?? instanceContext?.storage?.repos?.surfaceStateCache ?? instanceContext?.repos?.surfaceStateCache,
          ...options
        })
        return {
          enabled,
          surfaceState,
          surfaceLayout: {
            dialogKinds: surfaceLayout.DIALOG_SURFACE_KINDS,
            focusableSelector: surfaceLayout.SURFACE_FOCUSABLE_SELECTOR,
            clampPosition: surfaceLayout.clampSurfacePosition,
            normalizePosition: surfaceLayout.normalizeSurfacePosition,
            nextFocusTarget: surfaceLayout.nextFocusTarget,
            positionPreferenceKey: surfaceLayout.surfacePositionPreferenceKey
          },
          createSurfaceStateCache,
          mergeSurfaceSnapshot: surfaceState.mergeSurfaceSnapshot,
          validateSource: (source, tag, options = {}) => host.validateCapsuleSource(source, tag, options),
          mount: (options = {}) => {
            const result = host.mountCapsule(options)
            if (!result.mounted) {
              if (instanceContext?.store?.set) instanceContext.store.set('toast', { message: `Capsule failed: ${result.error}`, kind: 'error' })
              return result
            }
            return result
          },
          fetchManifest: async (capsuleId, version) => {
            if (!(await enabled())) throw Object.assign(new Error('capsules_disabled'), { code: 'capsules_disabled' })
            const key = `${capsuleId}@${version}`
            if (manifestCache.has(key)) return manifestCache.get(key)
            const manifest = await api.getManifest(capsuleId, version)
            manifestCache.set(key, manifest)
            return manifest
          },
          fetchSurfaceState: async (surfaceId) => {
            if (!(await enabled())) throw Object.assign(new Error('capsules_disabled'), { code: 'capsules_disabled' })
            return api.getSurfaceState(surfaceId)
          },
          validateEvent: (manifest, event) => bridge.validateCapsuleEvent(manifest, event),
          createActionBridge: (options) => bridge.createCapsuleActionBridge({ api, ...options }),
          createAssetResolver: (options) => bridge.createCapsuleAssetResolver({ api, ...options }),
          parseAssetRef: bridge.parseAtollAssetRef
        }
      }
    }
  }
})
