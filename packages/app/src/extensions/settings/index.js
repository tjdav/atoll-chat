import { defineExtension } from '@atoll/extend'

/**
 * First-party Settings extension (`core.settings`).
 */
export default defineExtension({
  id: 'core.settings',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Settings',
  permissions: ['storage'],
  rail: {
    icon: { name: 'settings' },
    order: 90,
    placement: 'bottom',
    mobile: { placement: 'more' }
  },
  list: {
    route: 'settings',
    title: 'Settings',
    component: 'settings-nav-list'
  },
  detail: {
    route: 'settings-section',
    title: 'Settings',
    component: 'settings-detail-view',
    slots: {
      'extensions.rows': { multiple: true }
    },
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto'
  },
  overlays: [
    { route: 'settings-instance', title: 'Server / Instance', component: 'instance-select-modal', chrome: 'self' },
    { route: 'settings-devices', title: 'Linked devices', component: 'settings-devices-modal', chrome: 'self' },
    { route: 'settings-blocked', title: 'Blocked users', component: 'settings-blocked-modal', chrome: 'self' },
    { route: 'settings-password', title: 'Change password', component: 'settings-password-modal', chrome: 'self' },
    { route: 'settings-recovery', title: 'Regenerate recovery codes', component: 'settings-recovery-modal', chrome: 'self' },
    { route: 'settings-wallpaper', title: 'Wallpaper', component: 'modal-wallpaper-picker' },
    { route: 'settings-wipe', title: 'Emergency wipe', component: 'modal-emergency-wipe' },
    { route: 'settings-logout', title: 'Sign out', component: 'modal-logout-confirm' },
    { route: 'settings-logout-clear', title: 'Sign out and clear data', component: 'modal-logout-clear-confirm' },
    { route: 'settings-delete-account', title: 'Delete account', component: 'settings-delete-account-modal', chrome: 'self' }
  ]
})
