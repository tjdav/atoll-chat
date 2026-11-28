import { defineConfig } from 'coralite'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
  pages: './src/pages',
  mode: process.env.CORALITE_MODE === 'testing' ? 'testing' : 'production',
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' }
  ],
  // Plugins are registered at their canonical positions in src/config/plugin-order.js
  // as each implementation phase lands. See V2-00b / V2-00g.
  plugins: []
})
