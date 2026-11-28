import { definePlugin } from 'coralite'

/** Level 2, position 19 — slash command registry. */
export default definePlugin({
  name: 'command',
  server: {
    context: (pluginContext) => (instanceContext) => ({ list: () => ['help', 'status'] })
  },
  client: {
    context: (pluginContext) => {
      const commands = new Map([['help', { name: 'help', description: 'List every available command' }]])
      return (instanceContext) => ({
        list: () => [...commands.values()],
        register: (command) => commands.set(command.name, command),
        run: (name, args) => commands.get(name)?.handler?.(args) ?? null
      })
    }
  }
})
