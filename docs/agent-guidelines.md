# Agent Guidelines

## Interaction

- The user may not be at the computer. Never ask them to "look at the window" or check something locally; capture a screenshot or attach the output file and show it in chat.
- When asked to mock UI, show the mockup visually first and wait for the user's choice before implementing.

## UI design & copy

All UI rules live in **[docs/design-system.md](docs/design-system.md)** — single source of truth:

- Design tokens (semantic colors, spacing, radius, type scale, focus ring) in `src/index.css`
- Approved component anatomy / variants / states (Switch is the reference implementation)
- ARIA APG control selection (Switch vs Checkbox, Radio Group, Tabs, Menu, Dialog…)
- MUST / SHOULD / MAY rules with machine-checkable or screenshot-verifiable methods
- WCAG 2.2 AA thresholds
- Microcopy method, parentheses allowlist, zh-TW glossary for `src/i18n.ts` (`en` / `zh-TW` / `ja`)
- Progressive disclosure and signifier principles
- Design lint, baseline violations, migration path, and expiring exception process

Before changing UI, read that document and run `npm run design:lint`. Do not duplicate UI rules here.

## Generation & Metadata Rules

- **Never generate or refine using an input image's embedded metadata** (PNG metadata such as model, slots, LoRAs, prompts, CFG, sampler, scheduler, clipSkip, seed, or detailer settings). Always use the active UI settings/state. If metadata exists on an image, importing it must be an explicit user action (to be added as an opt-in option later), never implicit during generation or refinement.
- **All image generation must provide Live Preview unless the user opts out** (i.e. `previewMode === "none"`). This includes every sampling pass across all modes and pipelines (txt2img, img2img, inpaint, Hires Fix, Face/Hand Fix / detailer passes, prompt scheduling / DGL, and MCP-triggered generation). Default to the active preview mode (falling back from `"tae"` to `"proj"` when no `tae` slot is available), and surface step previews in the UI whenever the pass is running.

## Workflow

- When asked to "rebuild alpha app" (formerly "rebuild dev app"), build the release binary with `SNGTOO_DEV_BUILD=1` (`$env:SNGTOO_DEV_BUILD='1'; npx tauri build --no-bundle` in PowerShell) so `src-tauri/target/release/sngtoo.exe` (used by the **Sngtoo (Alpha)** shortcut) reports `is_dev = true` and disables auto-updates. See [docs/development.md](development.md).
- Before opening a PR, verify with `npx tsc --noEmit`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml`, and `npm run design:lint`.
- Offline E2E (`npm run e2e:ci`) is manual before PRs because hosted Windows CI runners are headless (see [docs/e2e.md](docs/e2e.md)); live GPU generation E2E (`npm run e2e:generation`) stays manual too.
- Do not commit generated files (`src-tauri/gen/schemas/*`), mockups, e2e artifacts, or `preview.png` unless asked.
