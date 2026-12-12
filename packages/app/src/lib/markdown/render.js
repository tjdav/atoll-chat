import { ALLOWED_ATTRS, ALLOWED_TAGS, MARKDOWN_CACHE_LIMIT } from './config.js'

const cache = new Map()

export function escapeHtml (value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Parses the supported Markdown subset. This does not sanitize: callers that
 * put the result in the DOM must use renderMarkdown.
 */
export async function parseMarkdown (source) {
  const { default: snarkdown } = await import('snarkdown')
  return snarkdown(String(source ?? ''))
    // snarkdown emits <s> for ~~strike~~; the client spec names <del>.
    .replace(/<s>/g, '<del>')
    .replace(/<\/s>/g, '</del>')
}

/**
 * Renders a message body to sanitized HTML. In a browser DOMPurify enforces the
 * narrow allowlist; without a DOM (unit tests) it falls back to escaped text.
 */
export async function renderMarkdown (source) {
  const text = String(source ?? '')
  if (cache.has(text)) return cache.get(text)

  let html
  try {
    const parsed = await parseMarkdown(text)
    const { default: DOMPurify } = await import('dompurify')
    html = typeof DOMPurify.sanitize === 'function'
      ? DOMPurify.sanitize(parsed, {
        ALLOWED_TAGS,
        ALLOWED_ATTRS,
        ALLOW_DATA_ATTR: false
      })
      : escapeHtml(text)
  } catch {
    html = escapeHtml(text)
  }

  cache.set(text, html)
  if (cache.size > MARKDOWN_CACHE_LIMIT) cache.delete(cache.keys().next().value)
  return html
}
