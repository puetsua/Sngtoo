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

## End-to-end tests

See [e2e.md](e2e.md) for the offline CI suite (`npm run e2e:ci`), fixture
prerequisites, artifacts, and the manual GPU generation E2E
(`npm run e2e:generation`). Before opening a PR, run the checks listed in
[AGENTS.md](../AGENTS.md) and `npm run e2e:ci` (or rely on the PR workflow
`.github/workflows/e2e.yml`).
