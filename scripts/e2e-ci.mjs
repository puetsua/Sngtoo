// Runs the full offline e2e suite (no GPU, models or network needed) against
// the debug app binary: welcome screen, Settings dev-build info, Settings
// General/Paths/Engine persistence, LoRA browser, TAESD settings and MCP
// workspace tools. Run locally via `npm run e2e:ci` (hosted Windows CI runners
// are headless; see docs/e2e.md).
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP)
//   - vite dev server on :1420 for `tauri dev` binaries; a `cargo build` /
//     `tauri build --debug` binary with embedded assets also works
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixtures use zh-TW)
//   - free localhost port 17871 for MCP test (override SNGTOO_E2E_MCP_PORT)
// Screenshots/logs go to SNGTOO_E2E_OUT_DIR (default: e2e-artifacts/).
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFixtureDir, defaultAppExe, repoRoot, sleep, writeFixtureConfig,
} from "./e2e-harness.mjs";

const outDir = process.env.SNGTOO_E2E_OUT_DIR || join(repoRoot, "e2e-artifacts");
mkdirSync(outDir, { recursive: true });
const logPath = join(outDir, "e2e-ci.log");
writeFileSync(logPath, "");

const legacyFixture = createFixtureDir("ci-legacy");
// e2e-settings-dev-build expects a config folder and reads SNGTOO_E2E_CWD.
writeFixtureConfig(legacyFixture, {
  language: "zh-TW",
  restoreSessionOnLaunch: false,
  outputDir: join(legacyFixture, "outputs"),
  mcpEnabled: false,
  previewMode: "none",
});

const baseEnv = {
  ...process.env,
  SNGTOO_E2E_APP: defaultAppExe,
  SNGTOO_E2E_OUT_DIR: outDir,
  SNGTOO_E2E_CWD: legacyFixture,
  SNGTOO_E2E_TIMEOUT_MS: process.env.SNGTOO_E2E_TIMEOUT_MS ?? String(4 * 60 * 1000),
};

const suite = [
  { name: "welcome-screen", script: "scripts/e2e-welcome-screen.mjs", args: [join(outDir, "e2e-welcome-screen.png")] },
  { name: "settings-dev-build", script: "scripts/e2e-settings-dev-build.mjs", args: [join(outDir, "e2e-settings-dev-build.png")] },
  { name: "settings-general", script: "scripts/e2e-settings-general.mjs", args: [join(outDir, "e2e-settings-general.png")] },
  { name: "lora-browser", script: "scripts/e2e-lora-browser.mjs", args: [join(outDir, "e2e-lora-browser.png")] },
  { name: "taesd-settings", script: "scripts/e2e-taesd-settings.mjs", args: [join(outDir, "e2e-taesd-settings.png")] },
  { name: "wd14-interrogate", script: "scripts/e2e-wd14-interrogate.mjs", args: [join(outDir, "e2e-wd14-interrogate.png")] },
  { name: "mcp-workspace", script: "scripts/e2e-mcp-workspace.mjs", args: [join(outDir, "e2e-mcp-workspace.png")] },
];

const log = (line) => {
  console.log(line);
  appendFileSync(logPath, `${line}\n`);
};

const runOne = (item) =>
  new Promise((resolve) => {
    log(`\n===== e2e: ${item.name} =====`);
    const child = spawn(process.execPath, [item.script, ...item.args], {
      cwd: repoRoot,
      env: baseEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const onData = (buf) => {
      const text = buf.toString("utf8");
      process.stdout.write(text);
      appendFileSync(logPath, text);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => {
      log(`TIMEOUT e2e: ${item.name} after 6 minutes`);
      try { child.kill(); } catch { /* ignore */ }
    }, 6 * 60 * 1000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      log(`===== e2e result: ${item.name} -> ${code === 0 ? "PASS" : `FAIL (code=${code}, signal=${signal})`} =====`);
      resolve({ name: item.name, code });
    });
  });

const results = [];
try {
  for (const item of suite) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await runOne(item));
    await sleep(400);
  }
} finally {
  try { rmSync(legacyFixture, { recursive: true, force: true }); } catch { /* ignore */ }
}

const failed = results.filter((r) => r.code !== 0);
log(`\nE2E CI SUITE: ${failed.length === 0 ? "PASS" : `FAIL (${failed.map((f) => f.name).join(", ")})`} — artifacts in ${outDir}`);
process.exit(failed.length === 0 ? 0 : 1);
