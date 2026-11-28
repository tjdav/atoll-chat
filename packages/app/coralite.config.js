import { defineConfig } from 'coralite'

import platformPlugin from './src/plugins/platform-plugin.js'
import storagePlugin from './src/plugins/storage-plugin.js'
import i18nPlugin from './src/plugins/i18n-plugin.js'
import iconsPlugin from './src/plugins/icons-plugin.js'
import secureStoragePlugin from './src/plugins/secure-storage-plugin.js'
import capabilitiesPlugin from './src/plugins/capabilities-plugin.js'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
  pages: './src/pages',
  mode: process.env.CORALITE_MODE === 'testing' ? 'testing' : 'production',
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' }
  ],
  // Level 0 plugins are registered at their canonical positions 0–5.
  // Remaining plugins land in later phases, in the order defined by
  // src/config/plugin-order.js. See V2-00b / V2-00g.
  plugins: [
    platformPlugin(),
    storagePlugin(),
    i18nPlugin(),
    iconsPlugin(),
    secureStoragePlugin(),
    capabilitiesPlugin()
  ]
})
