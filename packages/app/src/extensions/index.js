import chat from './chat/index.js'
import media from './media/index.js'
import links from './links/index.js'
import calls from './calls/index.js'
import hangouts from './hangouts/index.js'
import settings from './settings/index.js'
import profile from './profile/index.js'
import join from './join/index.js'
import admin from './admin/index.js'
import bots from './bots/index.js'
import operatorConsole from './operator-console/index.js'

/**
 * Ordered list of bundled Atoll extensions: ten first-party `core.*`
 * extensions plus the normal (non-core) operator console extension.
 */
export const extensions = [
  chat,
  media,
  links,
  calls,
  hangouts,
  settings,
  profile,
  join,
  admin,
  bots,
  operatorConsole
]
