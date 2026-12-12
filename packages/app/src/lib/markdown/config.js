/**
 * Markdown rendering is deliberately small (V2-117): inline formatting, links,
 * lists and block quotes only. Raw HTML is never trusted.
 */
export const ALLOWED_TAGS = Object.freeze([
  'strong',
  'em',
  'del',
  'code',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'br',
  'p'
])

export const ALLOWED_ATTRS = Object.freeze({
  a: ['href']
})

/** Bound the rendered-message cache so long-lived threads do not grow forever. */
export const MARKDOWN_CACHE_LIMIT = 200
