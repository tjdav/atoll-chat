/**
 * Capsule host bridge. Validation and mounting MUST go through Coralite's
 * runtime APIs; no app-side eval/innerHTML/iframe loader is permitted.
 */
export function validateCapsuleSource (source, tag, coralite = globalThis.window?.__coralite__) {
  if (!source || typeof source !== 'string') return { valid: false, errors: [{ code: 'empty_source', message: 'component source required' }] }
  if (typeof coralite?.validateModule !== 'function') {
    return { valid: false, errors: [{ code: 'coralite_validator_unavailable', message: 'Coralite validateModule API required' }] }
  }
  try {
    const result = coralite.validateModule(source, { expectedTag: tag, filePath: `<capsule:${tag}>` })
    if (result?.valid === undefined) {
      return { valid: false, errors: result?.errors ?? [{ code: 'invalid_validation_result', message: 'validator returned no result' }] }
    }
    const raw = Array.isArray(result.errors) ? result.errors : Array.isArray(result.diagnostics) ? result.diagnostics : []
    const errors = raw
      .filter((entry) => entry && (entry.severity === undefined || entry.severity === 'error'))
      .map((entry) => ({
        code: entry.code ?? 'validation_error',
        message: entry.message ?? String(entry),
        ...(entry.line !== undefined ? { line: entry.line } : {}),
        ...(entry.column !== undefined ? { column: entry.column } : {})
      }))
    return { ...result, errors }
  } catch (error) {
    return { valid: false, errors: [{ code: 'validation_failed', message: String(error?.message ?? error) }] }
  }
}

export function mountCapsule ({ container, tag, source, state = {}, actions = {}, onAction, coralite = globalThis.window?.__coralite__ } = {}) {
  if (!container) return { mounted: false, error: 'missing_container' }
  const validation = validateCapsuleSource(source, tag, coralite)
  if (!validation.valid) return { mounted: false, error: 'validation_failed', errors: validation.errors }
  if (typeof coralite?.mountRawComponent !== 'function') {
    return { mounted: false, error: 'coralite_raw_mount_api_required' }
  }
  try {
    const handle = coralite.mountRawComponent({ tag, source, container, state, actions, emit: onAction })
    return { mounted: true, validation, destroy: () => handle?.destroy?.(), update: (next) => handle?.update?.(next) }
  } catch (error) {
    return { mounted: false, error: 'mount_failed', message: String(error?.message ?? error) }
  }
}
