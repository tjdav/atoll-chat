import { defineConfig } from 'coralite'
import listsPlugin from 'coralite/plugins/lists'
import verifyStorePlugin from './src/plugins/verify-store-plugin.js'
import iconsPlugin from '../app/src/plugins/icons-plugin.js'
import i18nPlugin from '../app/src/plugins/i18n-plugin.js'
import chatFixture from './src/plugins/fixtures/chat-plugin.js'
import authFixture from './src/plugins/fixtures/auth-plugin.js'
import routerFixture from './src/plugins/fixtures/router-plugin.js'
import extensionsFixture from './src/plugins/fixtures/extensions-plugin.js'
import cryptoFixture from './src/plugins/fixtures/crypto-plugin.js'
import notificationRouterFixture from './src/plugins/fixtures/notification-router-plugin.js'
import { DEFAULT_LOCALE, LOCALES } from '../app/src/locales/index.js'

export default defineConfig({
  output: './dist',
  components: './.generated/src/extensions/chat/components',
  pages: './src/pages',
  public: './public',
  mode: 'testing',
  compilerOptimizations: 'all',
  incremental: true,
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' }
  ],
  preserveTestId: true,
  plugins: [
    listsPlugin(),
    verifyStorePlugin,
    iconsPlugin,
    i18nPlugin({ locales: LOCALES, defaultLocale: DEFAULT_LOCALE }),
    chatFixture,
    authFixture,
    routerFixture,
    extensionsFixture,
    cryptoFixture,
    notificationRouterFixture
  ]
})
