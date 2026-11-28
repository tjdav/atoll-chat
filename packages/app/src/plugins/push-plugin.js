import { definePlugin } from 'coralite'

/** Level 3, position 27 — push token registration. */
export default definePlugin({
  name: 'push',
  server: { context: (pluginContext) => (instanceContext) => ({ token: () => null }) },
  client: {
    context: (pluginContext) => {
      let token = null
      return (instanceContext) => ({
        token: () => token,
        register: async (nextToken) => {
          const response = await fetch('/api/v1/users/me/push-token', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: nextToken })
          })
          if (!response.ok) throw new Error(`Push registration failed with ${response.status}`)
          token = nextToken
        },
        onNotification: () => {}
      })
    }
  }
})
