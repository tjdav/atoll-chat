# Google Stitch reference exports

This folder holds visual references generated with Google Stitch. They are **input material only** —
the authoritative rendered UI is `packages/design/` (the living Coralite spec) and its generated
screenshots in `packages/design/screenshots/`.

## Layout

- `raw/` — unmodified Stitch exports, including each screen's `code.html` and the Stitch-generated
  `DESIGN.md`. Never edit these.
- `mobile/`, `tablet/`, `desktop/` — curated copies named with the handover's §4 screen numbers.
- `index.md` — screen → file → platform → status, with notes on hallucinations and gaps.

## Policy

- Stitch hallucinations (branding, copy, features absent from the client spec) are recorded in
  `index.md` and ignored. They do not change the app.
- A screen that is genuinely missing from the spec is promoted to a requirement: add a §4 entry to
  `handover.md`, a task to `docs/plan/amendments-register.md`, and a status of
  `missing-requirement` here.
- If a `screen.png` export is blank or broken, re-render it from the sibling `code.html` with Playwright
  and note the re-render in `index.md`. The raw export stays untouched.
