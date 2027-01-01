import { definePlugin } from 'coralite'

/**
 * Level 0, position 8 — client-side media probing, thumbnailing and container
 * metadata extraction powered by Mediabunny.
 */
export default definePlugin({
  name: 'media',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      processAttachment: async () => null,
      extractMetadataThumbnails: async () => [],
      extractMetadataThumbnail: async () => null,
      extractPoster: async () => null,
      generateThumbnail: async () => null,
      transcodeVideo: async () => { throw new Error('Video transcoding is unavailable') },
      capabilities: () => ({ webCodecs: false })
    })
  },
  client: {
    context: async (_pluginContext) => {
      const pipeline = await import('../lib/media/pipeline.js')
      const metadata = await import('../lib/media/metadata-thumbnail.js')
      const poster = await import('../lib/media/poster.js')
      const thumbnail = await import('../lib/media/thumbnail.js')
      const video = await import('../lib/media/transcode/video.js')

      return (_instanceContext) => ({
        processAttachment: (file, options) => pipeline.processAttachment(file, options),
        extractMetadataThumbnails: (file, options) => metadata.extractMetadataThumbnails(file, options),
        extractMetadataThumbnail: (file, options) => metadata.extractMetadataThumbnail(file, options),
        extractPoster: (file, atTimeMs = 1000, options) => poster.extractPoster(file, atTimeMs, options),
        generateThumbnail: (source, options) => thumbnail.generateThumbnail(source, options),
        transcodeVideo: (source, preset, options) => video.transcodeVideo(source, preset, options),
        capabilities: () => ({ webCodecs: video.supportsWebCodecs() })
      })
    }
  }
})
