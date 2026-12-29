/**
 * Shared helpers for rendering user avatars in dynamic DOM surfaces.
 */

/** Initials shown when a user has no avatar image. */
export function initialsForName(name, fallback = '?') {
  const clean = String(name ?? '').replace(/^@/, '').trim()
  if (!clean) return fallback
  const parts = clean.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    const first = [...parts[0]][0] ?? ''
    const second = [...parts[1]][0] ?? ''
    return `${first}${second}`.toUpperCase()
  }
  return [...clean].slice(0, 2).join('').toUpperCase()
}

/**
 * Binds a plain `<img>` + initials element to a user's resolved avatar.
 * Falls back to initials while loading, when absent, or on load error.
 */
export function bindUserAvatar({ chat, userId, name = '', img, initialsEl = null, rootEl = null, signal } = {}) {
  if (!img) return { refresh: async () => {} }
  if (initialsEl) {
    initialsEl.textContent = initialsForName(name)
    initialsEl.hidden = false
  }
  let generation = 0
  let currentSrc = ''

  const show = (src) => {
    currentSrc = src || ''
    if (currentSrc) {
      img.src = currentSrc
      img.hidden = false
      if (initialsEl) initialsEl.hidden = true
      rootEl?.setAttribute?.('data-has-avatar', 'true')
    } else {
      img.removeAttribute('src')
      img.hidden = true
      if (initialsEl) initialsEl.hidden = false
      rootEl?.removeAttribute?.('data-has-avatar')
    }
  }

  img.addEventListener('error', () => {
    if (currentSrc && img.getAttribute('src') === currentSrc) show('')
  }, { signal })

  const load = async () => {
    const mine = ++generation
    if (!userId || !chat?.userAvatar) {
      show('')
      return
    }
    const src = await Promise.resolve(chat.userAvatar(userId)).catch(() => '') ?? ''
    if (signal?.aborted || mine !== generation) return
    show(src)
  }

  const off = chat?.onUserAvatarChange?.((changedUserId) => {
    if (!changedUserId || changedUserId === userId) void load()
  }, signal)
  signal?.addEventListener?.('abort', () => { if (typeof off === 'function') off() }, { once: true })
  void load()
  return { refresh: load }
}
