import { defineExtension } from '@atoll/extend'

/**
 * First-party Profile extension (`core.profile`).
 */
export default defineExtension({
  id: 'core.profile',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Profile',
  permissions: [],
  detail: {
    route: 'profile',
    title: 'Profile',
    component: 'profile-edit-view',
    chrome: 'self',
    surfaces: ['overlay'],
    defaultSurface: 'overlay',
    back: 'auto'
  }
})
