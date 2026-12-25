export const DEFAULT_ROOM_THEME = 'default'

export const ROOM_THEMES = Object.freeze([
  Object.freeze({ id: 'default', labelKey: 'chatroomsettingsmodal.text.themeDefault' }),
  Object.freeze({ id: 'ocean', labelKey: 'chatroomsettingsmodal.text.themeOcean' }),
  Object.freeze({ id: 'forest', labelKey: 'chatroomsettingsmodal.text.themeForest' }),
  Object.freeze({ id: 'dusk', labelKey: 'chatroomsettingsmodal.text.themeDusk' }),
  Object.freeze({ id: 'sunrise', labelKey: 'chatroomsettingsmodal.text.themeSunrise' }),
  Object.freeze({ id: 'midnight', labelKey: 'chatroomsettingsmodal.text.themeMidnight' }),
  Object.freeze({ id: 'blossom', labelKey: 'chatroomsettingsmodal.text.themeBlossom' }),
  Object.freeze({ id: 'plain', labelKey: 'chatroomsettingsmodal.text.themePlain' })
])

const THEME_IDS = new Set(ROOM_THEMES.map((theme) => theme.id))

export function normalizeRoomTheme(value) {
  return typeof value === 'string' && THEME_IDS.has(value) ? value : DEFAULT_ROOM_THEME
}

export function roomThemePreferenceKey(roomId) {
  return `room:theme:${String(roomId ?? '').trim() || 'default'}`
}

export function currentRoomTheme(preferences, roomId) {
  return normalizeRoomTheme(preferences?.get?.(roomThemePreferenceKey(roomId)))
}
