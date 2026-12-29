import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'extensions',
  client: {
    context: () => () => ({
      emit: async () => {}
    })
  }
})
