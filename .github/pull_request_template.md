## Checks

- [ ] `npx tsc --noEmit`
- [ ] `npm run build`
- [ ] `cargo check --manifest-path src-tauri/Cargo.toml`
- [ ] `npm run design:lint`
- [ ] `npm run e2e:ci` (offline E2E; run locally with `npm run dev` serving `:1420`, the debug binary at `src-tauri/target/debug/sngtoo.exe`, UI language `zh-TW`, and no other Sngtoo instance open — see `docs/e2e.md`)
- [ ] For generation / Img2Img / metadata changes: `npm run e2e:generation` with a real engine, model weights and GPU (see `docs/e2e.md`)
