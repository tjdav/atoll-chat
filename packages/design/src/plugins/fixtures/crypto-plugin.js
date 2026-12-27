import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'crypto',
  client: {
    context: () => () => ({
      mlsSync: {
        createRoomGroup: async () => {},
        addMember: async () => {}
      }
    })
  }
})
