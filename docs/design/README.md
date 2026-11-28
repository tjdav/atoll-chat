# Design artifacts

- `handover.md` — design handover for the client design team and Google Stitch prompts. Includes
  the locked tokens, complete screen inventory, component/state matrix, and a generated screenshot
  index with links into the living spec.
- The authoritative reference is **not** this Markdown file: it is the Coralite 1.5.0 mockup
  instance in `packages/design/`, built from the shared `packages/ui/` component library.

## Regenerate

```sh
pnpm --filter @atoll/design inventory
pnpm --filter @atoll/design screenshots
```

Then rebuild `handover.md`: extract lines 65,059–67,627 of
`docs/specs/AC client team_chat-history.md`, append the generated screenshot index and
`packages/design/INVENTORY.md`, and re-apply the amendment notes in the handover preamble.

## Conventions

- Screens use the handover's §4 numbering; states are URL hashes (`#error`, `#rate-limited`, …).
- Floating surfaces share a positioning wrapper with their trigger.
- Shared classes live in `packages/ui/styles/base.css`; component-only CSS stays scoped.
