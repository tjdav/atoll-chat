import { definePlugin } from 'coralite'

/** Level 2, position 22 — local voice-message transcription (Whisper via ONNX). */
export default definePlugin({
  name: 'transcription',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ modes: () => ['fast', 'multilingual'] })
  },
  client: {
    context: async (_pluginContext) => {
      const models = await import('../lib/transcription/models.js')
      const loader = await import('../lib/transcription/model-loader.js')
      const inference = await import('../lib/transcription/inference.js')
      const quality = await import('../lib/transcription/quality-check.js')
      const cacheStore = loader.createModelCache()

      return (instanceContext) => {
        const manifestUrl = async () => {
          const capabilities = await instanceContext?.capabilities?.get?.().catch?.(() => null)
          return models.manifestUrlFor(capabilities)
        }
        const loadCurrentManifest = async (options = {}) => options.manifest ?? await loader.loadManifest({
          manifestUrl: options.manifestUrl ?? await manifestUrl(),
          fetchFn: options.fetchFn ?? globalThis.fetch,
          cacheStore: options.cacheStore ?? cacheStore,
          signal: options.signal
        })
        const notifyModelsChanged = () => {
          try {
            globalThis.dispatchEvent?.(new CustomEvent('atoll:stt-models-changed'))
          } catch {}
        }

        return {
          modes: () => [...models.TRANSCRIPTION_MODE_ORDER],

          multilingualModels: () => [...models.MULTILINGUAL_MODEL_ORDER],

          isBadTranscript: quality.isBadTranscript,

          /**
           * Transcribes an audio Blob/URL/ArrayBuffer (or decoded Float32Array)
           * locally with the requested mode. Audio never leaves the device;
           * only the model files are fetched from the configured instance.
           */
          async transcribe(audio, options = {}) {
            const result = await inference.transcribeWithEngine({
              audio,
              mode: options.mode ?? 'fast',
              variant: options.variant ?? options.multilingualModel ?? models.DEFAULT_MULTILINGUAL_MODEL,
              language: options.language ?? 'auto',
              durationMs: options.durationMs ?? null,
              manifest: options.manifest ?? null,
              manifestUrl: options.manifestUrl ?? await manifestUrl(),
              cacheStore: options.cacheStore ?? cacheStore,
              fetchFn: options.fetchFn ?? globalThis.fetch,
              signal: options.signal,
              onProgress: options.onProgress,
              loadTransformers: options.loadTransformers,
              decodeAudio: options.decodeAudio ?? inference.decodeAudioToMono,
              wasmPaths: options.wasmPaths,
              device: options.device
            })
            notifyModelsChanged()
            return result
          },

          /** Models currently cached on this device. */
          async getDownloadedModels(options = {}) {
            const manifest = await loadCurrentManifest(options)
            return loader.getDownloadedModels({
              manifest,
              cacheStore: options.cacheStore ?? cacheStore
            })
          },

          /** Manifest model catalog with local cache status. */
          async getAvailableModels(options = {}) {
            const manifest = await loadCurrentManifest(options)
            const entries = await loader.getModelCatalog({
              manifest,
              kind: 'stt',
              cacheStore: options.cacheStore ?? cacheStore
            })
            return entries.map((entry) => ({
              ...entry,
              labelKey: loader.modelLabelKeyFor(entry.mode, entry.variant, entry.id)
            }))
          },

          /** Downloads a manifest model ahead of time (used for optional models). */
          async downloadModel(modelId, options = {}) {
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

          /** Deletes a cached model (by id or mode) and drops its pipeline. */
          async deleteModel(modelIdOrMode, options = {}) {
            const manifest = await loadCurrentManifest(options)
            const deleted = await loader.deleteModel(modelIdOrMode, {
              manifest,
              cacheStore: options.cacheStore ?? cacheStore,
              variant: options.variant ?? models.DEFAULT_MULTILINGUAL_MODEL
            })
            if (deleted) {
              inference.disposePipelineCache()
              notifyModelsChanged()
            }
            return deleted
          }
        }
      }
    }
  }
})
