# @atoll/design — living design spec

> **Authority note (2026-12-25):** The normative design rules are in
> [`docs/specs/atoll-design-spec.md`](../../docs/specs/atoll-design-spec.md); implementation gaps are
> tracked in [`docs/specs/atoll-design-gaps.md`](../../docs/specs/atoll-design-gaps.md). This package
> is the executable gallery/screenshot instance used to inspect screens and catch drift.

A Coralite 1.5.0 instance that renders the client mockups using the **same components** as the real
app (`@atoll/ui`). Screenshots are generated artifacts, so the spec never drifts from the components.

## Commands

```sh
pnpm --filter @atoll/design check        # coralite check
pnpm --filter @atoll/design screenshots  # build + capture all states/viewports
pnpm --filter @atoll/design inventory    # regenerate INVENTORY.md from component sources
```

`pnpm --filter @atoll/design dev` serves the instance for interactive review.

## Layout

- `src/pages/` — one page per screen from §4 of the handover
- `../ui/components/` — canonical Coralite components (template id = custom-element tag)
- `../ui/styles/` — design tokens and base CSS; copied to `assets/css` at build time
- `tests/screens.spec.js` — Playwright capture matrix
- `screenshots/` — generated PNGs, committed
- `INVENTORY.md` — generated component/attribute/getter/testid matrix
- `reference/` — optional screenshots supplied by the design team

## Authoring a screen

1. Author or extend the component in `packages/ui/components/` using `defineComponent`.
2. Add a page in `src/pages/` that only consumes components. Link the two CSS assets.
3. Drive state variants from `location.hash` inside the component's `client` block.
4. Run `pnpm --filter @atoll/design inventory` then `pnpm --filter @atoll/design screenshots`.

Do not pass changing values from a parent component into a child component attribute — Coralite 1.5.0
does not re-render the child after hydration. Keep dynamic state in the owning component.

## Known framework findings (1.5.0)

- Getters take a context object: `({ state }) => ...`.
- `data-testid` must be static text; builds strip it unless `CORALITE_PRESERVE_TESTID=true`.
- `[hidden] { display: none !important; }` is required for getter-driven visibility.
