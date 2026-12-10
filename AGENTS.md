# Coralite Architecture & Development Rules (AGENTS.md)

## Core Architectural Invariants
1. **Dumb Template Invariant**:
   - Component templates (`<template>`) contain flat `{{ token }}` placeholders ONLY.
   - NO JavaScript expressions (e.g., `{{ count + 1 }}`), NO dot notation, NO inline event listeners (`onclick=""`).
   - All derived UI logic MUST reside in synchronous derived getters inside `export const getters = { ... }` with destructured context `({ state }) => ...`.

2. **Serialization Boundary**:
   - The `export function client()` block is serialized into browser runtime code.
   - Top-level static ES imports or outer module variables CANNOT be closed over inside `client()`.
   - Use dynamic `await import(...)` inside `async function client()` or `async function server()`.
   - Lazy dependency stylesheets (`.css`) MUST be loaded dynamically inside `client()` via `await import('pkg/styles.css', { signal })` (never via top-level static `import` or inside `server()`, which triggers `CORALITE-E109`).

3. **Attribute Primitives**:
   - Component attributes (`export const attributes = { ... }`) strictly support `String`, `Number`, and `Boolean` primitives.
   - `Array` and `Object` attribute types are BLOCKED to prevent state pollution.
   - Initialize complex objects in `export function server()` or manage them in `state`.

4. **Two-Phase Plugin Context**:
   - Plugins use `export default definePlugin({ ... })`.
   - Plugin context functions MUST be Two-Phase curried:
     `context: (pluginContext) => (instanceContext) => ({ ... })`

5. **Component & Page Structure**:
   - Coralite components live in `src/components/*.html` containing `<template>`, `<style>`, and `<script type="module">` using top-level named exports (`export function` for `server`, `client`, `onError`; `export const` for `attributes`, `getters`, `style`, `slots`, `provide`, `consume`, `formControl`, `listStrategy`). Legacy `defineComponent` is retained strictly for backwards compatibility.
   - Pages live in `src/pages/*.html` and use top-level named exports (`export function` for `paths`, `server`, `client`, `onError`; `export const` for `meta`, `getters`, `style`, `provide`). Legacy `definePage` is retained strictly for backwards compatibility.

6. **No Defensive Guards & Encapsulation**:
   - Every destructured context key (`state`, `refs`, `signal`, `emit`, etc.) is guaranteed by the framework. Never guard context keys or check `typeof window` in `client()` or `server()`.
   - Target elements locally using `refs('name')` inside `client()` and pass `{ signal }` to all `addEventListener` calls.
   - Pages are strictly consumers of custom element components and must not manipulate component internals directly.

## Page Composition & Component Reuse
- **Standard HTML is First-Class**: Standard semantic HTML elements (`<header>`, `<main>`, `<article>`, `<section>`, `<h1>`–`<h6>`, `<p>`, `<a>`, etc.) are natural and encouraged for document structure, typography, and static content.
- **Reuse Existing Components**: Before introducing new interactive controls, widgets, or complex UI blocks into a page, check `src/components/` to see if the project has already defined a component for that purpose.
- **Avoid Markup Duplication**: When the project provides a custom element for a pattern (such as a navigation bar, card, dialog, or theme toggle), compose using that custom element rather than copy-pasting duplicate markup across pages.
- **When to Create Components**: Author a new custom element in `src/components/` when creating an interactive or reusable UI widget/pattern that will be used across multiple pages. For page-specific static structure and text content, use standard semantic HTML.
- **Respect Slots**: When using custom elements that accept nested content, project child content into their declared `<slot>`s.

## Primitives vs Components
- `packages/ui` is the shared design system: `styles/tokens.css`, `styles/base.css` (`c-*` utility classes) and the `ui-*` primitives from client spec §11.1. `packages/design` is its gallery.
- **Add a primitive** (`ui-*` in `packages/ui/components`) only when it is generic, has no app domain knowledge (no rooms, messages, calls, settings or plugin APIs), is configured through String/Number/Boolean attributes, slots or `lists`, and is reused by at least two surfaces or extensions.
- **Anything domain-specific is an app component** (`packages/app/src/extensions/<ext>/components`), even when it is reused inside the app. Compose existing primitives instead of duplicating their markup or restyling them locally.
- **Reuse before creating**: check `packages/ui/components`, the extension's own components and the design gallery first.
- **Register every new component** in `packages/app/coralite.config.js`; the build does not discover new files on its own.
