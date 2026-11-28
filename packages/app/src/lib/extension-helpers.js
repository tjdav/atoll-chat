/**
 * Helpers covering the define* gaps found in V2-V-17.
 * These mirror the planned @atoll/extend API and should move upstream when the SDK team bumps it.
 */

export function defineCommand(command = {}) {
  if (!command.name || typeof command.name !== 'string') throw new Error('defineCommand requires a name')
  if (typeof command.handler !== 'function') throw new Error('defineCommand requires a handler')
  return Object.freeze({ ...command })
}

export function defineSetting(setting = {}) {
  if (!setting.key || typeof setting.key !== 'string') throw new Error('defineSetting requires a key')
  if (!/^[a-z][a-zA-Z0-9]*$/.test(setting.key)) throw new Error('defineSetting key must be camelCase')
  if (!setting.type) throw new Error('defineSetting requires a type')
  return Object.freeze({ ...setting })
}

export function defineTrigger(trigger = {}) {
  if (!trigger.id || typeof trigger.id !== 'string') throw new Error('defineTrigger requires an id')
  if (!trigger.event || typeof trigger.event !== 'string') throw new Error('defineTrigger requires an event')
  return Object.freeze({ ...trigger })
}
