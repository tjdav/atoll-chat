import { defineConfig } from 'coralite'

export default defineConfig({
  output: './dist',
  components: './components',
  pages: './pages',
  mode: 'testing',
  externalStyles: ['./styles/tokens.css', './styles/base.css']
})
