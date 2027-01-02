import {
  API_VERSION_PATTERN,
  COMMAND_ARG_TYPES,
  COMMAND_NAME_PATTERN,
  COMPONENT_TAG_PATTERN,
  CORE_COMMANDS,
  DOMAIN_PATTERN,
  EVENT_NAME_PATTERN,
  EXTENSION_API_VERSION,
  HOST_API_PATTERN,
  ID_PATTERN,
  PERMISSIONS,
  PREFERENCE_KEY_PATTERN,
  RESERVED_KEY_LEADING_CHAR,
  RESERVED_PREFERENCE_KEYS,
  RESERVED_PREFERENCE_PREFIXES,
  RESERVED_ROUTES,
  RESERVED_SLOTS,
  ROUTE_PATTERN,
  SCHEMA_TYPE_PATTERN,
  SETTING_SCOPES,
  SETTING_TYPES,
  SLOT_TARGET_PATTERN
} from './constants.js'

const FIRST_PARTY_ALLOWLIST = new Set([
  'core.chat',
  'core.media',
  'core.documents',
  'core.links',
  'core.calls',
  'core.settings',
  'core.hangouts',
  'core.profile',
  'core.join',
  'core.admin',
  'core.bots',
  'core.calling',
  'core.whiteboard',
  'core.search',
  'core.files',
  'core.notifications'
])

/**
 * Validates the detailed shape of an extension definition object.
 * Throws a plain Error with a descriptive message in the form
 * `<context>: <reason>. <suggestion>` on validation failure.
 *
 * @param {object} ext - Extension definition object.
 */
export function validateExtensionShape(ext) {
  if (!ext || typeof ext !== 'object' || Array.isArray(ext)) {
    throw new Error('Extension definition must be a plain object')
  }

  // id
  if (typeof ext.id !== 'string' || !ext.id) {
    throw new Error('Extension id must be a non-empty string')
  }
  if (!ID_PATTERN.test(ext.id)) {
    throw new Error(`extension '${ext.id}': id must match ^[a-z0-9]+(\\.[a-z0-9-]+)+$. Use lowercase alphanumeric dot-separated sections.`)
  }
  if (ext.id.startsWith('core.') && !FIRST_PARTY_ALLOWLIST.has(ext.id)) {
    throw new Error(`extension '${ext.id}': id prefix 'core.' is reserved for first-party extensions. Use a vendor prefix like 'vendor.myext'.`)
  }

  const extCtx = `extension '${ext.id}'`

  // Reject deprecated v1 preferences field
  if (ext.preferences !== undefined) {
    throw new Error(`${extCtx}.preferences: 'preferences' is deprecated. Declare synced keys in 'settings' (use hidden: true for non-UI keys).`)
  }

  // apiVersion
  if (typeof ext.apiVersion !== 'string' || !ext.apiVersion) {
    throw new Error(`${extCtx}: apiVersion must be a non-empty string. Declare a valid semver version string like '1.0.0'.`)
  }
  if (!API_VERSION_PATTERN.test(ext.apiVersion)) {
    throw new Error(`${extCtx}: apiVersion must be a valid semver string. Declare a valid semver version string like '1.0.0'.`)
  }

  // hostApi
  if (typeof ext.hostApi !== 'string' || !ext.hostApi) {
    throw new Error(`${extCtx}: hostApi must be a non-empty string. Specify the minimum host API version supported (e.g. '^1.0').`)
  }
  if (!HOST_API_PATTERN.test(ext.hostApi)) {
    throw new Error(`${extCtx}: hostApi '${ext.hostApi}' is not a valid version range. Use a range like '^1.0' or '1.0.0'.`)
  }
  validateHostApiCompatibility(extCtx, ext.hostApi)

  // label required if rail is present
  if (ext.rail !== null && ext.rail !== undefined) {
    if (ext.label === null || ext.label === undefined || (typeof ext.label !== 'string' && typeof ext.label !== 'function')) {
      throw new Error(`${extCtx}: label is required when rail is declared. Provide a label string or getter.`)
    }
  }

  // detail
  if (!ext.detail || typeof ext.detail !== 'object' || Array.isArray(ext.detail)) {
    throw new Error(`${extCtx}: detail must be a plain object. Provide a detail view configuration object.`)
  }
  validateSurfaceConfig(ext, `${extCtx}.detail`, ext.detail)

  // list (optional)
  if (ext.list !== null && ext.list !== undefined) {
    if (typeof ext.list !== 'object' || Array.isArray(ext.list)) {
      throw new Error(`${extCtx}.list: list must be a plain object. Provide a list view configuration object.`)
    }
    validateSurfaceConfig(ext, `${extCtx}.list`, ext.list)
  }

  // rail (optional)
  if (ext.rail !== null && ext.rail !== undefined) {
    if (typeof ext.rail !== 'object' || Array.isArray(ext.rail)) {
      throw new Error(`${extCtx}.rail: rail must be a plain object. Provide a rail configuration object.`)
    }
    if (!ext.rail.icon || typeof ext.rail.icon !== 'object' || typeof ext.rail.icon.name !== 'string' || !ext.rail.icon.name) {
      throw new Error(`${extCtx}.rail.icon: rail.icon.name must be a non-empty string. Provide a valid icon name object.`)
    }
    if (typeof ext.rail.order !== 'number' || !Number.isFinite(ext.rail.order)) {
      throw new Error(`${extCtx}.rail.order: rail.order must be a finite number. Specify a numeric order index.`)
    }
    if (ext.rail.placement !== undefined && ext.rail.placement !== null && !['top', 'bottom'].includes(ext.rail.placement)) {
      throw new Error(`${extCtx}.rail.placement: rail.placement must be "top" or "bottom".`)
    }
    if (ext.rail.visible !== undefined && ext.rail.visible !== null && typeof ext.rail.visible !== 'function') {
      throw new Error(`${extCtx}.rail.visible: rail.visible must be a function.`)
    }
  }

  // Ensure array container checks
  const arrayFields = [
    'permissions',
    'domains',
    'overlays',
    'slots',
    'emits',
    'publicEvents',
    'listens',
    'triggers',
    'commands',
    'settings',
    'sessions',
    'assets'
  ]
  for (const field of arrayFields) {
    if (ext[field] !== null && ext[field] !== undefined && !Array.isArray(ext[field])) {
      throw new Error(`${extCtx}.${field}: field must be an array. Provide an array of ${field} definitions.`)
    }
  }

  // 1. Permissions
  if (Array.isArray(ext.permissions)) {
    ext.permissions.forEach((perm, idx) => {
      const pCtx = `${extCtx}.permissions[${idx}]`
      if (typeof perm !== 'string' || !PERMISSIONS.includes(perm)) {
        throw new Error(`${pCtx}: unknown permission '${perm}'. Allowed: ${PERMISSIONS.join(', ')}.`)
      }
    })
  }

  // 2. Domains
  if (Array.isArray(ext.domains)) {
    ext.domains.forEach((domain, idx) => {
      const dCtx = `${extCtx}.domains[${idx}]`
      if (typeof domain !== 'string' || !DOMAIN_PATTERN.test(domain)) {
        throw new Error(`${dCtx}: invalid domain '${domain}'. Provide a valid hostname such as 'api.example.com' or '*.example.com'.`)
      }
    })
  }

  // 3. Overlays
  if (Array.isArray(ext.overlays)) {
    const overlayRoutes = new Set()
    ext.overlays.forEach((overlay, idx) => {
      const oCtx = `${extCtx}.overlays[${idx}]`
      if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) {
        throw new Error(`${oCtx}: overlay must be a plain object. Provide an overlay configuration object.`)
      }
      validateSurfaceConfig(ext, oCtx, overlay)
      if (overlayRoutes.has(overlay.route)) {
        throw new Error(`${oCtx}.route: duplicate overlay route '${overlay.route}' within '${ext.id}'.`)
      }
      overlayRoutes.add(overlay.route)
    })
  }

  // 4. Slots
  if (Array.isArray(ext.slots)) {
    ext.slots.forEach((item, idx) => {
      const sCtx = `${extCtx}.slots[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${sCtx}: slot item must be a plain object. Provide slot mounting properties.`)
      }
      if (typeof item.slot !== 'string' || !SLOT_TARGET_PATTERN.test(item.slot)) {
        throw new Error(`${sCtx}.slot: invalid slot format '${item.slot}'. Expected <shortId>.<slotName>.`)
      }
      if (RESERVED_SLOTS.includes(item.slot)) {
        throw new Error(`${sCtx}.slot: slot '${item.slot}' is reserved. Reserved slots: ${RESERVED_SLOTS.join(', ')}.`)
      }
      if (typeof item.component !== 'string' || !COMPONENT_TAG_PATTERN.test(item.component)) {
        throw new Error(`${sCtx}.component: component '${item.component}' must be a valid hyphenated custom element tag name.`)
      }
      validateComponentTag(ext, `${sCtx}.component`, item.component)

      if (typeof item.order !== 'number' || !Number.isFinite(item.order)) {
        throw new Error(`${sCtx}.order: order must be a finite number. Specify numeric slot ordering.`)
      }
      if (item.visible !== undefined && item.visible !== null && typeof item.visible !== 'function') {
        throw new Error(`${sCtx}.visible: visible must be a function or null/undefined. Provide a visibility predicate function.`)
      }
    })
  }

  // 5. Emits / PublicEvents
  const validateEventDecl = (eventList, fieldName, allowHandler) => {
    if (!Array.isArray(eventList)) return
    eventList.forEach((item, idx) => {
      const eCtx = `${extCtx}.${fieldName}[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${eCtx}: item must be a plain object. Provide event declaration details.`)
      }
      if (typeof item.event !== 'string' || !EVENT_NAME_PATTERN.test(item.event)) {
        throw new Error(`${eCtx}.event: invalid event name '${item.event}'. Expected format <namespace>:<event-name>.`)
      }
      if (item.schema !== undefined && item.schema !== null) {
        if (typeof item.schema !== 'object' || Array.isArray(item.schema)) {
          throw new Error(`${eCtx}.schema: schema must be a plain object. Provide key-type mapping object.`)
        }
        for (const [sKey, sVal] of Object.entries(item.schema)) {
          if (typeof sVal !== 'string' || !SCHEMA_TYPE_PATTERN.test(sVal)) {
            throw new Error(`${eCtx}.schema.${sKey}: invalid schema type '${sVal}'. Expected primitive or union schema type string.`)
          }
        }
      }
      if (allowHandler && item.handler !== undefined && item.handler !== null && typeof item.handler !== 'function') {
        throw new Error(`${eCtx}.handler: publicEvent handler must be a function.`)
      }
    })
  }
  validateEventDecl(ext.emits, 'emits', false)
  validateEventDecl(ext.publicEvents, 'publicEvents', true)

  // 6. Listens
  if (Array.isArray(ext.listens)) {
    ext.listens.forEach((item, idx) => {
      const lCtx = `${extCtx}.listens[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${lCtx}: item must be a plain object. Provide listener details.`)
      }
      if (typeof item.event !== 'string' || !EVENT_NAME_PATTERN.test(item.event)) {
        throw new Error(`${lCtx}.event: invalid event name '${item.event}'. Expected format <namespace>:<event-name>.`)
      }
      if (typeof item.handler !== 'function') {
        throw new Error(`${lCtx}.handler: listener handler must be a function.`)
      }
    })
  }

  // 7. Triggers
  if (Array.isArray(ext.triggers)) {
    const triggerIds = new Set()
    ext.triggers.forEach((item, idx) => {
      const tCtx = `${extCtx}.triggers[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${tCtx}: trigger must be a plain object.`)
      }
      if (typeof item.id !== 'string' || !item.id) {
        throw new Error(`${tCtx}.id: trigger id must be a non-empty string.`)
      }
      if (triggerIds.has(item.id)) {
        throw new Error(`${tCtx}.id: duplicate trigger id '${item.id}' in '${ext.id}'.`)
      }
      triggerIds.add(item.id)
      if (typeof item.event !== 'string' || !EVENT_NAME_PATTERN.test(item.event)) {
        throw new Error(`${tCtx}.event: invalid event name '${item.event}'. Expected format <namespace>:<event-name>.`)
      }
      if (item.filter !== undefined && item.filter !== null && typeof item.filter !== 'function') {
        throw new Error(`${tCtx}.filter: trigger filter must be a function.`)
      }
      if (item.handler !== undefined && item.handler !== null && typeof item.handler !== 'function') {
        throw new Error(`${tCtx}.handler: trigger handler must be a function.`)
      }
    })
  }

  // 8. Commands
  if (Array.isArray(ext.commands)) {
    const cmdNames = new Set()
    ext.commands.forEach((item, idx) => {
      const cCtx = `${extCtx}.commands[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${cCtx}: command must be a plain object.`)
      }
      if (typeof item.name !== 'string' || !COMMAND_NAME_PATTERN.test(item.name)) {
        throw new Error(`${cCtx}.name: command name '${item.name}' must match ^[a-z][a-z0-9-]*$.`)
      }
      if (CORE_COMMANDS.includes(item.name)) {
        throw new Error(`${cCtx}.name: command '${item.name}' collides with a core command. Choose a different name.`)
      }
      if (cmdNames.has(item.name)) {
        throw new Error(`${cCtx}.name: duplicate command name '${item.name}' in '${ext.id}'.`)
      }
      cmdNames.add(item.name)
      if (typeof item.handler !== 'function') {
        throw new Error(`${cCtx}.handler: command handler must be a function.`)
      }
      if (item.description !== undefined && typeof item.description !== 'string') {
        throw new Error(`${cCtx}.description: command description must be a string.`)
      }
      if (item.args !== undefined) {
        if (!Array.isArray(item.args)) {
          throw new Error(`${cCtx}.args: command args must be an array.`)
        }
        item.args.forEach((arg, aIdx) => {
          const aCtx = `${cCtx}.args[${aIdx}]`
          if (!arg || typeof arg !== 'object' || Array.isArray(arg)) {
            throw new Error(`${aCtx}: arg must be a plain object.`)
          }
          if (typeof arg.type !== 'string' || !COMMAND_ARG_TYPES.includes(arg.type)) {
            throw new Error(`${aCtx}.type: invalid arg type '${arg.type}'. Allowed: ${COMMAND_ARG_TYPES.join(', ')}.`)
          }
          if (arg.type === 'select' && (!Array.isArray(arg.options) || arg.options.length === 0)) {
            throw new Error(`${aCtx}.options: select arg must declare a non-empty options array.`)
          }
        })
      }
    })
  }

  // 9. Settings (unified v2 12-field declarative schema)
  if (Array.isArray(ext.settings)) {
    const settingKeys = new Set()
    ext.settings.forEach((item, idx) => {
      const sCtx = `${extCtx}.settings[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${sCtx}: setting definition must be a plain object.`)
      }
      if (typeof item.key !== 'string' || !item.key) {
        throw new Error(`${sCtx}.key: setting key must be a non-empty string.`)
      }
      if (item.key.startsWith(RESERVED_KEY_LEADING_CHAR)) {
        throw new Error(`${sCtx}.key: setting key '${item.key}' cannot start with '${RESERVED_KEY_LEADING_CHAR}'.`)
      }
      if (RESERVED_PREFERENCE_KEYS.includes(item.key)) {
        throw new Error(`${sCtx}.key: setting key '${item.key}' is reserved.`)
      }
      for (const pfx of RESERVED_PREFERENCE_PREFIXES) {
        if (item.key.startsWith(pfx)) {
          throw new Error(`${sCtx}.key: setting key '${item.key}' uses reserved prefix '${pfx}'.`)
        }
      }
      if (!PREFERENCE_KEY_PATTERN.test(item.key)) {
        throw new Error(`${sCtx}.key: setting key '${item.key}' must be camelCase matching ^[a-z][a-zA-Z0-9]*$.`)
      }
      if (settingKeys.has(item.key)) {
        throw new Error(`${sCtx}.key: duplicate setting key '${item.key}' in '${ext.id}'.`)
      }
      settingKeys.add(item.key)

      if (typeof item.type !== 'string' || !SETTING_TYPES.includes(item.type)) {
        throw new Error(`${sCtx}.type: setting type '${item.type}' is invalid. Allowed: ${SETTING_TYPES.join(', ')}.`)
      }
      const scope = item.scope ?? 'user'
      if (!SETTING_SCOPES.includes(scope)) {
        throw new Error(`${sCtx}.scope: invalid setting scope '${scope}'. Allowed: ${SETTING_SCOPES.join(', ')}.`)
      }
      if (item.type === 'file' && scope !== 'room') {
        throw new Error(`${sCtx}.scope: setting type 'file' must declare scope: 'room'.`)
      }
      if ((item.type === 'select' || item.type === 'multiselect') && (!Array.isArray(item.options) || item.options.length === 0)) {
        throw new Error(`${sCtx}.options: setting type '${item.type}' must declare a non-empty options array.`)
      }
      if (!item.hidden && (typeof item.label !== 'string' || !item.label)) {
        throw new Error(`${sCtx}.label: visible setting must declare a non-empty label string.`)
      }
    })
  }

  // 10. Sessions
  if (Array.isArray(ext.sessions)) {
    ext.sessions.forEach((item, idx) => {
      const sessCtx = `${extCtx}.sessions[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${sessCtx}: session definition must be a plain object.`)
      }
      if (typeof item.type !== 'string' || !/^[a-z][a-z0-9-]*$/.test(item.type)) {
        throw new Error(`${sessCtx}.type: session type '${item.type}' must be lowercase kebab-case string.`)
      }
      if (typeof item.maxParticipants !== 'number' || !Number.isInteger(item.maxParticipants) || item.maxParticipants <= 0) {
        throw new Error(`${sessCtx}.maxParticipants: maxParticipants must be a positive integer.`)
      }
      if (typeof item.maxPerRoom !== 'number' || !Number.isInteger(item.maxPerRoom) || item.maxPerRoom <= 0) {
        throw new Error(`${sessCtx}.maxPerRoom: maxPerRoom must be a positive integer.`)
      }
      if (typeof item.heartbeatInterval !== 'number' || !Number.isInteger(item.heartbeatInterval) || item.heartbeatInterval <= 0) {
        throw new Error(`${sessCtx}.heartbeatInterval: heartbeatInterval must be a positive integer in seconds.`)
      }
      if (item.metadata !== undefined && item.metadata !== null) {
        if (typeof item.metadata !== 'object' || Array.isArray(item.metadata)) {
          throw new Error(`${sessCtx}.metadata: metadata must be a plain object.`)
        }
        for (const [mKey, mVal] of Object.entries(item.metadata)) {
          if (typeof mVal !== 'string') {
            throw new Error(`${sessCtx}.metadata.${mKey}: session metadata values must be strings.`)
          }
        }
      }
      if (item.signaling !== undefined && item.signaling !== null) {
        if (typeof item.signaling !== 'object' || Array.isArray(item.signaling)) {
          throw new Error(`${sessCtx}.signaling: signaling must be a plain object.`)
        }
        for (const [sigKey, sigVal] of Object.entries(item.signaling)) {
          if (!sigVal || typeof sigVal !== 'object' || Array.isArray(sigVal)) {
            throw new Error(`${sessCtx}.signaling.${sigKey}: signaling entry must be a plain object.`)
          }
          for (const [k, v] of Object.entries(sigVal)) {
            if (typeof v !== 'string') {
              throw new Error(`${sessCtx}.signaling.${sigKey}.${k}: signaling entry values must be strings.`)
            }
          }
        }
      }
    })
  }

  // 11. Assets
  if (Array.isArray(ext.assets)) {
    ext.assets.forEach((item, idx) => {
      const aCtx = `${extCtx}.assets[${idx}]`
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${aCtx}: asset definition must be a plain object.`)
      }
      if (typeof item.src !== 'string' || !item.src) {
        throw new Error(`${aCtx}.src: src must be a non-empty string path.`)
      }
      if (typeof item.dest !== 'string' || !item.dest) {
        throw new Error(`${aCtx}.dest: dest must be a non-empty string path.`)
      }
    })
  }

  // 12. Locales
  if (ext.locales !== undefined && ext.locales !== null) {
    if (typeof ext.locales !== 'object' || Array.isArray(ext.locales)) {
      throw new Error(`${extCtx}.locales: locales must be a plain object.`)
    }
    if (typeof ext.locales.default !== 'string' || !ext.locales.default) {
      throw new Error(`${extCtx}.locales.default: default locale must be a non-empty string.`)
    }
    if (!ext.locales.files || typeof ext.locales.files !== 'object' || Array.isArray(ext.locales.files)) {
      throw new Error(`${extCtx}.locales.files: locale files map must be a plain object.`)
    }
    for (const [locKey, locFile] of Object.entries(ext.locales.files)) {
      if (typeof locFile !== 'string' || !locFile) {
        throw new Error(`${extCtx}.locales.files.${locKey}: locale file path must be a non-empty string.`)
      }
    }
  }

  // Lifecycle hooks
  const hookFields = ['onRegister', 'onActivate', 'onDeactivate']
  for (const field of hookFields) {
    if (ext[field] !== null && ext[field] !== undefined && typeof ext[field] !== 'function') {
      throw new Error(`${extCtx}.${field}: lifecycle hook must be a function or null.`)
    }
  }
}

function validateSurfaceConfig(ext, contextPath, surface) {
  if (typeof surface.route !== 'string' || !surface.route) {
    throw new Error(`${contextPath}.route: route must be a non-empty string. Provide a valid kebab-case route name.`)
  }
  if (!ROUTE_PATTERN.test(surface.route)) {
    throw new Error(`${contextPath}.route: route '${surface.route}' must match ^[a-z][a-z0-9-]*$. Use lowercase kebab-case string.`)
  }
  if (RESERVED_ROUTES.includes(surface.route)) {
    throw new Error(`${contextPath}.route: route '${surface.route}' is reserved. Reserved routes: ${RESERVED_ROUTES.join(', ')}. Use a custom route name.`)
  }
  if (typeof surface.component !== 'string' || !surface.component) {
    throw new Error(`${contextPath}.component: component must be a non-empty string. Provide a custom element tag name.`)
  }
  validateComponentTag(ext, `${contextPath}.component`, surface.component)

  if (typeof surface.title !== 'string' && typeof surface.title !== 'function') {
    throw new Error(`${contextPath}.title: title must be a non-empty string or function. Provide a title string or getter.`)
  }
}

function validateHostApiCompatibility(extCtx, hostApi) {
  const sdkMajor = Number(EXTENSION_API_VERSION.split('.')[0])
  const cleaned = hostApi.replace(/^(\^|~|>=)/, '')
  const reqMajor = Number(cleaned.split('.')[0])
  if (hostApi.startsWith('>=') ? sdkMajor < reqMajor : sdkMajor !== reqMajor) {
    throw new Error(`${extCtx}: hostApi '${hostApi}' is incompatible with SDK host API '${EXTENSION_API_VERSION}'. Target '^${sdkMajor}.0'.`)
  }
}

/**
 * Validates custom element component tag naming rules.
 */
function validateComponentTag(ext, contextPath, tagName) {
  if (!COMPONENT_TAG_PATTERN.test(tagName)) {
    throw new Error(`${contextPath}: component '${tagName}' must be a valid hyphenated custom element tag name matching ^[a-z][a-z0-9]*(-[a-z0-9]+)+$.`)
  }
  if (!ext.id.startsWith('core.')) {
    const slug = ext.id.split('.').pop()
    const requiredPrefix = `x-${slug}-`
    if (!tagName.startsWith(requiredPrefix)) {
      throw new Error(`${contextPath}: component '${tagName}' must start with '${requiredPrefix}' for extension '${ext.id}'. Use '${requiredPrefix}${tagName}'.`)
    }
  }
}
