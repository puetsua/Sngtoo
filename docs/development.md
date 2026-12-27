# Development

Install dependencies:

```bash
npm install
```

For UI development with hot reload:

```bash
npm run tauri dev
```

To build the desktop app:

```bash
npx tauri build --no-bundle
```

The output is `src-tauri/target/release/sngtoo.exe`.

To rebuild the **Sngtoo (Dev)** app (release binary marked as dev with `is_dev = true`, git-hash version, and auto-updates disabled — see `src-tauri/build.rs`):

```powershell
$env:SNGTOO_DEV_BUILD='1'; npx tauri build --no-bundle
```

(The **Sngtoo (Dev)** Start Menu shortcut points to `src-tauri/target/release/sngtoo.exe`, not `target/debug/sngtoo.exe`.)

## End-to-end tests

See [e2e.md](e2e.md) for the offline E2E suite (`npm run e2e:ci`), fixture
prerequisites, artifacts, the CI evaluation result (hosted Windows runners are
headless, so the suite is manual), and the manual GPU generation E2E
(`npm run e2e:generation`). Before opening a PR, run the checks listed in
[AGENTS.md](../AGENTS.md) and `npm run e2e:ci`.
