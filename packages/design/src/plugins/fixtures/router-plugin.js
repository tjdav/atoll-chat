import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'router',
  client: {
    context: () => () => ({
      navigate: () => {},
      dismiss: () => {}
    })
  }
})
