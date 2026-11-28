import { defineConfig } from 'coralite'

import platformPlugin from './src/plugins/platform-plugin.js'
import storagePlugin from './src/plugins/storage-plugin.js'
import i18nPlugin from './src/plugins/i18n-plugin.js'
import iconsPlugin from './src/plugins/icons-plugin.js'
import secureStoragePlugin from './src/plugins/secure-storage-plugin.js'
import capabilitiesPlugin from './src/plugins/capabilities-plugin.js'
import authPlugin from './src/plugins/auth-plugin.js'
import storeActionsPlugin from './src/plugins/store-actions-plugin.js'
import routerPlugin from './src/plugins/router-plugin.js'
import floatingPlugin from './src/plugins/floating-plugin.js'
import lifecyclePlugin from './src/plugins/lifecycle-plugin.js'
import deepLinkPlugin from './src/plugins/deep-link-plugin.js'
import turnPlugin from './src/plugins/turn-plugin.js'
import biometricsPlugin from './src/plugins/biometrics-plugin.js'
import pickersPlugin from './src/plugins/pickers-plugin.js'
import syncPlugin from './src/plugins/sync-plugin.js'
import preferencesPlugin from './src/plugins/preferences-plugin.js'
import chatPlugin from './src/plugins/chat-plugin.js'
import socketPlugin from './src/plugins/socket-plugin.js'
import commandPlugin from './src/plugins/command-plugin.js'
import cryptoPlugin from './src/plugins/crypto-plugin.js'
import outboxPlugin from './src/plugins/outbox-plugin.js'
import transcriptionPlugin from './src/plugins/transcription-plugin.js'
import speechPlugin from './src/plugins/speech-plugin.js'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
  pages: './src/pages',
  mode: process.env.CORALITE_MODE === 'testing' ? 'testing' : 'production',
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' }
  ],
  // Levels 0–2 are registered at canonical positions 0–23.
  // Remaining plugins land in later phases, in the order defined by
  // src/config/plugin-order.js. See V2-00b / V2-00g.
  plugins: [
    platformPlugin(),
    storagePlugin(),
    i18nPlugin(),
    iconsPlugin(),
    secureStoragePlugin(),
    capabilitiesPlugin(),
    authPlugin(),
    storeActionsPlugin(),
    routerPlugin(),
    floatingPlugin(),
    lifecyclePlugin(),
    deepLinkPlugin(),
    turnPlugin(),
    biometricsPlugin(),
    pickersPlugin(),
    syncPlugin(),
    preferencesPlugin(),
    chatPlugin(),
    socketPlugin(),
    commandPlugin(),
    cryptoPlugin(),
    outboxPlugin(),
    transcriptionPlugin(),
    speechPlugin()
  ]
})
