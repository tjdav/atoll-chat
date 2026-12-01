import { DEFAULT_MAX_PREFERENCE_BYTES, DEFAULT_STORAGE_QUOTA_BYTES } from '@atoll/extend'
import { extensions as firstPartyExtensions } from '../../extensions/index.js'
import { resolveHostServices } from './host-services.js'

/**
 * Client-side extension bootstrap module loaded by @atoll/extend/plugin via
 * Coralite client.config.bootstrapModule.
 */
export const extensions = firstPartyExtensions

export const resolveServices = resolveHostServices

export const limits = {
  maxStorageBytes: DEFAULT_STORAGE_QUOTA_BYTES,
  maxPreferenceValueBytes: DEFAULT_MAX_PREFERENCE_BYTES
}
