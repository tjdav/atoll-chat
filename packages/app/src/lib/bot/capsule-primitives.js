/**
 * Loads the Coralite primitive component definitions used by a validated
 * Capsule UI AST. Generated markup is created after validation, so the
 * runtime cannot discover its `ui-*` tags from page markup alone.
 */

export function collectCapsuleUiTags (ast) {
  const tags = new Set()
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.tag === 'string') tags.add(node.tag)
    for (const child of node.children ?? []) visit(child)
  }
  visit(ast)
  return [...tags]
}

export async function loadCapsulePrimitiveComponents (ast) {
  const tags = collectCapsuleUiTags(ast).filter((tag) => tag.startsWith('ui-'))
  const load = globalThis.__coralite__?.dom?.loadComponent
  if (typeof load !== 'function') return []
  await Promise.all(tags.map((tag) => Promise.resolve().then(() => load(tag)).catch(() => {})))
  return tags
}
