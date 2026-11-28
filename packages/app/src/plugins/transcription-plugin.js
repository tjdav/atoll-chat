import { definePlugin } from 'coralite'

/** Level 2, position 22 — voice-message transcription facade. */
export default definePlugin({
  name: 'transcription',
  server: {
    context: (pluginContext) => (instanceContext) => ({ modes: () => ['fast', 'accurate'] })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      modes: () => ['fast', 'accurate', 'multilingual'],
      transcribe: async () => ''
    })
  }
})
