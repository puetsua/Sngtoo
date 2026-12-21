# AGENTS.md

- Never ask the user to check the local screen; show screenshots and outputs in chat.
- For UI mocks, show the visual first and wait for the user's choice before implementing.
- UI rules have a single source: [docs/design-system.md](docs/design-system.md) (tokens, approved components, ARIA APG control selection, WCAG 2.2 AA thresholds, microcopy/glossary, progressive disclosure/signifiers, design lint). Do not duplicate or diverge from UI rules here. Run `npm run design:lint` for UI changes; new violations must be fixed or use the expiring exceptions file, and the baseline may only shrink.
- Before a PR, run `npx tsc --noEmit`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml`, and `npm run design:lint`.
- A change is not done without e2e verification against the real app. Drive it through the bundled Tauri MCP bridge (`tauri-plugin-mcp-bridge`, ws://127.0.0.1:9223 `execute_js` scripted clicks/asserts — see `scripts/e2e-crop-preview.mjs`); never synthesize OS mouse/keyboard input or steal foreground.
- Do not commit generated files (`src-tauri/gen/schemas/*`), mockups, or `preview.png` unless asked.

See [docs/agent-guidelines.md](docs/agent-guidelines.md) for non-UI workflow details and [docs/design-system.md](docs/design-system.md) for all UI rules.
