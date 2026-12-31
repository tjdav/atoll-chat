# Atoll Chat client — authoring rules

Single source of truth for all 17 phase documents. Every task body inherits these rules.
Last verified against **Coralite 1.5.0** on 2026-11-28 using `packages/design` and `packages/ui`.

## Framework

- Pin `coralite@1.5.0`. There is no `coralite-scripts`; the CLI is `coralite`.
- `coralite check` is the lint gate. `mode: 'testing'` is used by the design instance.
- Components are `.html` files with `<template id="...">`, optional `<style>`, optional `<script type="module">`.
- Never use `customElements.define` or `class extends HTMLElement`. Always `defineComponent` from `coralite`.
- Pages only consume components. No page script may query or mutate component internals.

## Blocks and state

- Four isolated blocks: `attributes`, `server`, `getters`, `client`.
- `attributes` accept only `String`, `Number`, `Boolean`. Complex data comes from `server` or plugins.
- Getters **receive a context object**: `({ state }) => ...`. Using `(state) => ...` fails with `CORALITE-E105` in 1.5.0.
- Getters are pure and synchronous. Logic belongs in getters, not in the template.
- Template bindings are flat keys only — no dot notation, negation, or comparison in markup.
- `client` gets `{ state, signal, refs, root, instanceId, observe, ...plugins }`. Clean up listeners with `signal`.
- Select elements with `refs()`, never page-level `querySelector`.
- Never mutate state inside `observe()` callbacks. Replace top-level arrays instead.

## Plugins

- `client.init` / `server.init`: framework side effects only.
- `client.context` / `server.context` Phase 1: async API factory using `pluginContext`.
- Only `store` uses init. Nine plugins (auth, sync, preferences, chat, socket, outbox, push, deepLink, turn) create their API in context Phase 1.
- No singleton guards, ever.
- Never optional-chain guaranteed plugin or framework services/methods; only guard nullable results, optional callbacks or documented optional inputs.
- Canonical 34-plugin order is defined once in V2-00b and enforced by V2-00g.

## Styling and structure

- Structured data never crosses HTML attributes. Use slots for `<ui-select>` and `<ui-profile-group>`, primitive IDs for self-sufficient components, and `lists.bind` for collections.
- Style signature is destructured: `style: { '--aspect': ({ state }) => state.aspect }`.
- No inline event handlers. No inline `style=""`. All styling is token-based from `docs/specs/DESIGN.md`.
- Do not import `version` from `coralite`.

## Testing and design instance

- `data-testid` values must be static text; bound values are invalid.
- Production builds strip `data-testid` unless `CORALITE_PRESERVE_TESTID=true` is set at build time. The design instance sets it in its `screenshots` script.
- Use `document.createElement('tag-name')` for imperative mounting; never inject component tags via `innerHTML`.
- Screen state variants are driven by `location.hash` inside the component's `client` block, not by page scripts.
- Parent → child attribute changes do **not** re-render the child after hydration. Keep dynamic state inside the owning component's own template; do not push changing values into child component attributes.
- `[hidden] { display: none !important; }` is required globally, otherwise author CSS overrides the UA hidden rule.
- Floating surfaces (dropdowns, popovers, hover bars, reaction pickers) must be positioned against a wrapper that contains both the trigger and the surface. Never position them against the viewport or a full-height stage — that disconnects them from their parent. Use `position: relative` on the wrapper and `bottom/top: calc(100% + 8px)` on the surface.
- Coralite scopes component `<style>` to that component. Any class shared by more than one component (`.room-scrim`, `.room-modal`, `.auth-card`, `.c-btn`, …) must be defined in the global `base.css`, not inside one component's style block — otherwise the other components render unstyled and flush against the viewport.
- Do not bind the native `open` attribute on `<details>`; 1.5.0 did not expand it on state change. Use a plain button plus a `hidden="{{ … }}"` panel instead.
- App routes must be semantic (`/`, `/register/`, `/recover/`, `/app/`). Design handover section numbers (`4.1.2-…`) are screenshot identifiers only and must never become app URLs. Cross-page links in shared components are attributes with app-route defaults; the design instance overrides them.

## Atoll-specific conventions

- Settings keys use the `app:` prefix. The `_` prefix is rejected by the server; extensions cannot write `app:` keys.
- Auth derives the Ed25519 identity keypair from the OPAQUE `exportKey` using HKDF info `identity-ed25519-v1`.
- Secure storage holds `derived:preferences_key`, `derived:display_name_key`, `derived:device_name_key`, `derived:identity_private_key`.
- One database per user: `atoll_${userId}`. `auth.onSessionChange` opens/closes it; "log out and clear" deletes the file.
- All migrations live in V2-10 (0001–0011). No later `ALTER TABLE`.
- MLS commit is two-phase: `commitPendingProposals` → POST → `mergePendingCommit` on 2xx; on 409 clear the pending commit, process winner, retry.
- Read state: `POST /api/v1/users/me/read-state` with `{ room_id, last_read_message_id }`.
- Typing uses `socket.trigger()` with the `client-` prefix; P2P signalling uses `POST /api/v1/rooms/{id}/p2p/signal` and the `p2p.signal` user-channel event.
- KT uses the server-computed `leaf_hash`; internal nodes prepend `0x01`.
- Attachments: room-scoped multipart upload; `claimed_id` is lowercase hex SHA-256 of the full blob; `nonce_prefix` is 7 bytes of salt as base64url; `plaintext_size` is the **padded** bucket size; `encrypted_size` is actual bytes.
- Standard upload ceiling is the per-room clamped top bucket (128 MiB with v3.0.6 defaults), not the room's file-size limit. Larger files route to P2P via V2-87.
