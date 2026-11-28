import { defineConfig } from 'coralite'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
  pages: './src/pages',
  public: './public',
  mode: 'testing',
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' }
  ],
  preserveTestId: true
})
