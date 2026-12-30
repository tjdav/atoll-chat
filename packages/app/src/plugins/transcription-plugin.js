import { definePlugin } from 'coralite'

/** Level 2, position 22 — local voice-message transcription (TinyASR native / WASM). */
export default definePlugin({
  name: 'transcription',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      modes: () => ['fast'],
      multilingualModels: () => [],
      supportsMode: (mode) => mode === 'fast',
      isBadTranscript: () => false
    })
  },
  client: {
    context: async (_pluginContext) => {
      const loader = await import('../lib/transcription/model-loader.js')
      const models = await import('../lib/transcription/models.js')
      const inference = await import('../lib/transcription/inference.js')
      const quality = await import('../lib/transcription/quality-check.js')
      const native = await import('../lib/transcription/native.js')
      const cacheStore = loader.createModelCache()

      return (instanceContext) => {
        const nativePlugin = () => native.getNativeWhisper()
        const capabilitiesSnapshot = async () => await instanceContext?.capabilities?.get?.().catch?.(() => null)
        const manifestUrl = async () => {
          const capabilities = await capabilitiesSnapshot()
          return models.manifestUrlFor(capabilities)
        }
        const loadCurrentManifest = async (options = {}) => options.manifest ?? await loader.loadManifest({
          manifestUrl: options.manifestUrl ?? await manifestUrl(),
          fetchFn: options.fetchFn ?? globalThis.fetch,
          cacheStore: options.cacheStore ?? cacheStore,
          signal: options.signal
        })
        const loadNativeManifestFor = async (options = {}) => {
          const capabilities = options.capabilities ?? await capabilitiesSnapshot()
          const resolvedManifestUrl = options.manifestUrl ?? native.nativeManifestUrlFor(capabilities)
          if (options.manifest?.models) return { manifest: options.manifest, capabilities, resolvedManifestUrl }
          const manifest = await native.loadNativeManifest({
            manifestUrl: resolvedManifestUrl,
            fetchFn: options.fetchFn ?? globalThis.fetch,
            cacheStore: options.cacheStore ?? cacheStore,
            signal: options.signal
          })
          return { manifest, capabilities, resolvedManifestUrl }
        }
        const notifyModelsChanged = () => {
          try {
            globalThis.dispatchEvent?.(new CustomEvent('atoll:stt-models-changed'))
          } catch {}
        }

        return {
          modes: () => ['fast'],

          multilingualModels: () => [],

          supportsMode: (mode) => mode === 'fast',

          isBadTranscript: quality.isBadTranscript,

          /**
           * Transcribes an audio Blob/URL/ArrayBuffer (or decoded Float32Array)
           * locally with TinyASR. Audio never leaves the device; only the model
           * files are fetched from the configured instance.
           */
          async transcribe(audio, options = {}) {
            const plugin = nativePlugin()
            if (plugin) {
              const capabilities = await capabilitiesSnapshot()
              const result = await native.transcribeNative({
                audio,
                options,
                plugin,
                capabilities,
                fetchFn: options.fetchFn ?? globalThis.fetch,
                manifestUrl: options.manifestUrl ?? native.nativeManifestUrlFor(capabilities)
              })
              notifyModelsChanged()
              return result
            }
            const result = await inference.transcribeWithEngine({
              audio,
              language: options.language ?? 'auto',
              manifest: options.manifest ?? null,
              manifestUrl: options.manifestUrl ?? await manifestUrl(),
              cacheStore: options.cacheStore ?? cacheStore,
              fetchFn: options.fetchFn ?? globalThis.fetch,
              signal: options.signal,
              onProgress: options.onProgress,
              onPartial: options.onPartial,
              decodeAudio: options.decodeAudio,
              beamSize: options.beamSize ?? 4,
              contextTitle: options.contextTitle ?? options.context?.title,
              contextDescription: options.contextDescription ?? options.context?.description,
              contextCaption: options.contextCaption ?? options.context?.caption
            })
            notifyModelsChanged()
            return result
          },

          /** Models currently cached on this device. */
          async getDownloadedModels(options = {}) {
            const plugin = nativePlugin()
            if (plugin) {
              const { manifest } = await loadNativeManifestFor(options)
              const catalog = await native.getNativeModelCatalog({ manifest, plugin })
              return catalog
                .filter((model) => model.downloaded)
                .map((model) => ({
                  id: model.id,
                  version: model.version,
                  sizeBytes: model.sizeBytes,
                  mode: model.mode,
                  variant: model.variant,
                  modes: [model.mode]
                }))
            }
            const manifest = await loadCurrentManifest(options)
            return loader.getDownloadedModels({
              manifest,
              cacheStore: options.cacheStore ?? cacheStore
            })
          },

          /** Manifest model catalog with local cache status. */
          async getAvailableModels(options = {}) {
            const plugin = nativePlugin()
            if (plugin) {
              const { manifest } = await loadNativeManifestFor(options)
              const entries = await native.getNativeModelCatalog({ manifest, plugin })
              return entries.map((entry) => ({
                ...entry,
                labelKey: loader.modelLabelKeyFor(entry.mode, entry.variant)
              }))
            }
            const manifest = await loadCurrentManifest(options)
            const entries = await loader.getModelCatalog({
              manifest,
              kind: 'stt',
              cacheStore: options.cacheStore ?? cacheStore
            })
            return entries.map((entry) => ({
              ...entry,
              labelKey: loader.modelLabelKeyFor(entry.mode, entry.variant)
            }))
          },

          /** Downloads a manifest model ahead of time (used for optional models). */
          async downloadModel(modelId, options = {}) {
            const plugin = nativePlugin()
            if (plugin) {
              const { manifest, capabilities, resolvedManifestUrl } = await loadNativeManifestFor(options)
              const model = native.findNativeModel(manifest, modelId)
              const baseUrl = native.nativeBaseUrlFor(capabilities, resolvedManifestUrl)
              await native.downloadNativeModel({
                manifest,
                model,
                baseUrl,
                plugin,
                signal: options.signal,
                onProgress: options.onProgress
              })
              notifyModelsChanged()
              return {
                id: model.id,
                version: model.version,
                sizeBytes: model.files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0)
              }
            }
            const manifest = await loadCurrentManifest(options)
            const ensured = await loader.ensureModelById({
              manifest,
              kind: 'stt',
              modelId,
              baseUrl: manifest?.stt?.base_url,
              cacheStore: options.cacheStore ?? cacheStore,
              fetchFn: options.fetchFn ?? globalThis.fetch,
              signal: options.signal,
              onProgress: options.onProgress
            })
            notifyModelsChanged()
            return {
              id: ensured.model.id,
              version: ensured.model.version,
              sizeBytes: ensured.model.files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0)
            }
          },

          /** Deletes a cached model and drops its loaded TinyASR pipeline. */
          async deleteModel(modelId, options = {}) {
            const plugin = nativePlugin()
            if (plugin) {
              const { manifest } = await loadNativeManifestFor(options)
              const modelsList = Array.isArray(manifest?.models) ? manifest.models : []
              const model = modelsList.find((entry) => entry?.id === modelId)
              if (!model) return false
              await plugin.deleteModel({
                modelId: model.id,
                version: model.version
              })
              notifyModelsChanged()
              return true
            }
            const manifest = await loadCurrentManifest(options)
            const deleted = await loader.deleteModel(modelId, {
              manifest,
              cacheStore: options.cacheStore ?? cacheStore
            })
            if (deleted) {
              inference.disposePipelineCache(modelId)
              notifyModelsChanged()
            }
            return deleted
          }
        }
      }
    }
  }
})
