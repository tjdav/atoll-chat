import { defineConfig } from 'coralite'
import listsPlugin from 'coralite/plugins/lists'
import verifyStorePlugin from './src/plugins/verify-store-plugin.js'
import iconsPlugin from '../app/src/plugins/icons-plugin.js'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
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
  plugins: [listsPlugin(), verifyStorePlugin(), iconsPlugin]
})
