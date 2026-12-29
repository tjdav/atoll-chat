import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'notificationRouter',
  client: {
    context: () => () => ({
      show: () => null
    })
  }
})
