import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'auth',
  client: {
    context: () => () => ({
      session: () => ({ user_id: 'gallery-self', displayName: 'You' }),
      getToken: () => null,
      onSessionChange: () => () => {}
    })
  }
})
