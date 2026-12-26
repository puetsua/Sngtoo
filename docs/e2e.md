# End-to-End Tests

All E2E tests drive the real debug app through its bundled Tauri MCP bridge
(`tauri-plugin-mcp-bridge`, `ws://127.0.0.1:9223`) using `execute_js` DOM
interactions and native screenshots — no OS mouse/keyboard automation. Each
script starts the debug binary itself and requires that **no other Sngtoo
instance is running** (single-instance plugin), the UI language is `zh-TW`,
and, for `tauri dev` binaries, Vite serving the frontend on `:1420`.

## Offline suite (no GPU/model/engine)

`npm run e2e:ci` runs `scripts/e2e-ci.mjs` and writes screenshots/logs to
`SNGTOO_E2E_OUT_DIR` (default `e2e-artifacts/`).

### CI evaluation result (2026-12-23)

Running the GUI suite on GitHub Actions `windows-latest` was evaluated and
**does not work in hosted CI**: the debug app binary builds, Vite serves
`:1420`, and the Tauri MCP bridge port accepts connections, but the hosted
Windows runner has no interactive window station, so the Tauri `main` window
is never created and `execute_js` fails with `Window 'main' not found` /
`Script execution timeout`. Native screenshot capture and single-instance
assertions likewise need a real desktop session. The workflow is therefore
not enabled; run the offline suite locally before opening a PR (checklist in
`.github/pull_request_template.md`). A self-hosted runner with an interactive
desktop session could run the same `npm run e2e:ci` command unchanged.

Manual local run (Vite running via `npm run dev`, debug app built, no other
Sngtoo instance open, UI language `zh-TW`):

```bash
npm run e2e:ci
```

Every fixture script creates its own temporary base directory with
`sngtoo.json`, a placeholder `engine/sd-server.exe` (so the real backend uses
the fixture as its base dir without a GPU), model/LoRA fixtures, outputs and
cache, then removes it on exit.

| Script | npm script | Coverage |
|---|---|---|
| `scripts/e2e-welcome-screen.mjs` | `npm run e2e:welcome` | Welcome screen on launch: no tabs, recent `.sngtoo` list, File/Help menu bar, File menu Save/Save As disabled + Settings entry, Settings startup toggle, opening a recent file into the full workspace menu bar, closing back to welcome, New file / Ctrl+N, Ctrl+Shift+T reopen, document-only shortcuts ignored |
| `scripts/e2e-settings-dev-build.mjs` | `npm run e2e:settings` | About tab on a dev build: `get_build_info` isDev/version/hash, dev updates-disabled note, no check-update button |
| `scripts/e2e-settings-general.mjs` | `npm run e2e:settings-general` | Settings → General / Paths / Engine: field values, template tokens, add model dir + restart prompt, engine toggles/port/extra flags persisted to `sngtoo.json`, reopened UI state, TAESD/detailer/preprocessor guidance |
| `scripts/e2e-lora-browser.mjs` | `npm run e2e:lora` | LoRA Browser: index scan, search by trigger/folder, favorites/recent/base-model filters, custom cover + reset, copy-trigger feedback, favorite toggle, immediate selection toggling (no Cancel/Done footer) + close via X |
| `scripts/e2e-taesd-settings.mjs` | `npm run e2e:taesd` | TAESD preview mode hint (`vae_approx/`, Settings → Paths), Settings → Paths status/installed state/download guidance/Open folder, `get_taesd_models` catalog, unknown-id rejection |
| `scripts/e2e-mcp-workspace.mjs` | `npm run e2e:mcp` | Embedded MCP server: initialize/ping, 9-tool `tools/list`, MCP modal + Settings MCP tab, `get_workspace_state`, `set_prompt` (text + layers), `set_loras` replace/update/clear, `set_generation_params`, validation errors, `get_engine_status`, `list_gallery`, no-document error path |

## Live generation E2E (manual, GPU + model required)

`scripts/e2e-generation.mjs` (`npm run e2e:generation`) is intentionally not
run in CI because it needs a real `stable-diffusion.cpp` engine, model
weights and a GPU. It uses the engine/model paths from the repository's
`sngtoo.json` but writes outputs into an isolated fixture folder.

Prerequisites:

- `sngtoo.json` with a real `engineDir` containing `sd-server.exe` + runtime
  DLLs and `modelDirs` with at least one usable model (e.g. Anima/SDXL)
- `src-tauri/target/debug/sngtoo.exe` (or `SNGTOO_E2E_APP`); Vite on `:1420`
  for a `tauri dev` binary
- no other Sngtoo instance running; UI language `zh-TW`
- optional env: `SNGTOO_E2E_GEN_MODEL` (model label substring),
  `SNGTOO_E2E_GEN_SIZE` (default 512), `SNGTOO_E2E_GEN_STEPS` (default 8),
  `SNGTOO_E2E_GEN_SEED` (default 424242), `SNGTOO_E2E_GEN_PORT` (default
  17960), `SNGTOO_E2E_TIMEOUT_MS` (default 10 min)

Coverage: txt2img job submitted and a second job queued while busy → both
complete; result PNG files + `sngtoo.json` metadata (prompts, size, steps,
seed, model, batch, elapsed); metadata bar shows result values; result sent
to Img2Img as draft init and generates with its own metadata; "Open in new
file" restores prompt, size, steps and seed from PNG metadata.

```bash
SNGTOO_E2E_GEN_MODEL=waiANIMA_pw3 npm run e2e:generation
```

### Live Anima LoRA layout remap E2E (manual, GPU + Anima 1.0 & 2.9B required)

`npm run e2e:anima-lora` (`scripts/e2e-anima-lora-remap.mjs`) uses the real
engine and model folders from `sngtoo.json` (isolated fixture config/outputs and
engine port `17962` via `SNGTOO_E2E_LORA_PORT`) to verify 28 vs 40 block layout
classification, the split `Anima 1.0` / `Anima 2.9B` LoRA Browser filters and
compatibility states, and live generation on Anima 2.9B with a 28-block LoRA
through both `/img_gen` and DGL prompt scheduling. It checks the cached
`.sngtoo-cache` remapped safetensors contents, original-file SHA256 immutability,
and that cache files are excluded from the LoRA index.

### Live prompt scheduling E2E (manual, GPU + model required)

`npm run e2e:scheduling` (`scripts/e2e-prompt-scheduling.mjs`) runs against the
same real engine + GPU setup and verifies prompt scheduling (`[from:to:when]`,
`[from::when]`, `[to:when]`) end-to-end through the Tauri MCP bridge: prompt
syntax-only prompt help (plus `{a|b}` seeded wildcards), DGL `switch_predictor` trajectory determinism and switch
timing sensitivity, `[from:to:0]` static expansion, negative-prompt schedules,
LoRA loading in DGL mode, SDXL `batch_count=2` seeds and embedded PNG metadata,
img2img (including switches outside the strength window), ControlNet hints, masked inpaint on a
standard checkpoint, Hires Fix (Latent and Lanczos upscalers, using the final-stage `to`
prompt for the second pass), and MCP `generate_image` txt2img/img2img. Scheduled runs
currently route to DGL and return a clear error when combined with `ref_images`
reference-image inputs.

## Existing scripts

- `scripts/e2e-crop-preview.mjs` (`npm run e2e:crop`) — face/hand detailer
  crop preview, hover spotlight and bbox fallback; needs installed detailer
  models and a detection fixture PNG. With `SNGTOO_E2E_LIVE_GENERATE=1` it
  also runs a live txt2img + face/body refine pass with localization and
  overlay checks.
