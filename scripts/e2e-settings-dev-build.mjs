// E2E verification for Settings > About on a dev (debug) build, against the
// real app through its bundled Tauri MCP bridge (tauri-plugin-mcp-bridge,
// ws://127.0.0.1:9223). Drives the real UI via execute_js DOM clicks — no
// OS mouse involved.
//
// Prerequisites:
//   - vite dev server serving the frontend on :1420 (`npm run dev`)
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP to another debug build). A release build
//     reports isDev=false and will fail the dev-build assertions.
//   - a build that includes the get_build_info command (dev-build-info)
//   - app UI language zh-TW (selectors match zh-TW labels)
//   - no other Sngtoo instance running (single-instance plugin)
// Usage: node scripts/e2e-settings-dev-build.mjs [screenshotOut]
import { execSync, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const appExe =
  process.env.SNGTOO_E2E_APP ?? join(repoRoot, "src-tauri", "target", "debug", "sngtoo.exe");
const shotOut = process.argv[2] ?? join(repoRoot, "e2e-settings-dev-build.png");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

// Overall watchdog: a stuck poll can never hang the run indefinitely.
const overallTimeoutMs = Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 4 * 60 * 1000);
let app = null;
const watchdog = setTimeout(() => {
  console.log(`FAIL e2e timed out after ${Math.round(overallTimeoutMs / 1000)}s`);
  if (app) {
    try {
      execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" });
    } catch {
      app.kill();
    }
  }
  process.exit(1);
}, overallTimeoutMs);

// --- connect to the Tauri MCP bridge, launching the app only if needed ---
// Reuses an already-running app (e.g. the dev instance) so we don't spawn a
// second instance or steal focus from the user's window.
async function tryConnect() {
  try {
    const cand = new WebSocket("ws://127.0.0.1:9223");
    await new Promise((res, rej) => {
      cand.onopen = res;
      cand.onerror = rej;
    });
    return cand;
  } catch {
    return null;
  }
}

let ws = await tryConnect();
if (!ws) {
  if (!existsSync(appExe)) throw new Error(`debug app binary not found: ${appExe} (build it or set SNGTOO_E2E_APP)`);
  app = spawn(appExe, [], { cwd: process.env.SNGTOO_E2E_CWD ?? repoRoot, stdio: "ignore" });
  for (let i = 0; i < 60 && !ws; i++) {
    await sleep(1000);
    ws = await tryConnect();
  }
  if (!ws) throw new Error("Tauri MCP bridge (9223) never came up");
}

try {
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (command, args = {}) => {
    const id = `e2e-settings-${++seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`bridge send timed out: ${command}`));
      }, 15000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      ws.send(JSON.stringify({ id, command, args }));
    });
  };
  const exec = async (script) => {
    const r = await send("execute_js", { script });
    if (r.success === false) throw new Error(r.error ?? "execute_js failed");
    return r.data ?? null;
  };
  const poll = async (name, script, timeoutMs = 30000) => {
    const t0 = Date.now();
    let lastErr = null;
    while (Date.now() - t0 < timeoutMs) {
      try {
        const v = typeof script === "function" ? await script() : await exec(script);
        if (v) return v;
      } catch (e) {
        lastErr = e;
      }
      await sleep(500);
    }
    throw lastErr ?? new Error(`timeout waiting for ${name}`);
  };

  // 1. App mounted, IPC present.
  await poll(
    "app mounted",
    `return !!window.__TAURI_INTERNALS__?.invoke && (document.body.innerText.includes('新增檔案') || document.body.innerText.includes('文生圖'));`,
  );
  check("app mounted, Tauri IPC present", true);

  // 2. Backend command: a debug build reports isDev with version + git hash.
  await exec(`window.__e2eBuildInfo = undefined;
    window.__TAURI_INTERNALS__.invoke('get_build_info').then(v => { window.__e2eBuildInfo = v; }).catch(e => { window.__e2eBuildInfo = { error: String(e) }; });
    return true;`);
  const info = await poll("get_build_info result", `return window.__e2eBuildInfo ?? null;`);
  check("get_build_info isDev=true in debug build", info?.isDev === true, JSON.stringify(info));
  check("get_build_info version present", typeof info?.version === "string" && info.version.length > 0, info?.version);
  check("get_build_info gitHash is 7-char hex", /^[0-9a-f]{7}$/.test(info?.gitHash ?? ""), info?.gitHash);

  // 3. Enter the workspace if still on the welcome screen. With session
  // restore enabled the app may show a restore skeleton first: wait until
  // either the workspace is ready or restore loading has finished and the
  // welcome button exists, click once, then require the workspace (same
  // two-stage poll as e2e-crop-preview.mjs — a stalled-then-timed-out
  // restore lands on the welcome screen, where the click must still land).
  await poll(
    "welcome or workspace ready",
    `(() => { const txt = document.body.innerText; return (txt.includes('文生圖') && !!document.querySelector('[role=tab]')) || (document.querySelector('[data-restore-loading]') === null && txt.includes('新增檔案')); })()`,
    60000,
  );
  await exec(`(() => {
    if (document.querySelector('[role=tab]')) return true;
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('新增檔案'));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  await poll(
    "workspace ready",
    `return document.body.innerText.includes('文生圖') && !!document.querySelector('[role=tab]');`,
    30000,
  );
  await sleep(1000);

  // 4. The title bar no longer carries a version button.
  const versionPattern = `^v${(info?.version ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
  const titlebarVersion = await exec(
    `return [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => new RegExp(${JSON.stringify(versionPattern)}).test(t));`,
  );
  check("titlebar version button removed", Array.isArray(titlebarVersion) && titlebarVersion.length === 0, JSON.stringify(titlebarVersion));

  // 5. Help menu -> About opens Settings on the About tab: version with git
  // hash suffix, dev-build updates-disabled note, no check-for-updates UI.
  const helpOpened = await exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '說明');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check("help menu button clicked", helpOpened === true);
  await poll(
    "about menu item",
    `return !!([...document.querySelectorAll('[role=menuitem]')].find(x => x.textContent.includes('關於')));`,
    10000,
  );
  await exec(`(() => {
    const it = [...document.querySelectorAll('[role=menuitem]')].find(x => x.textContent.includes('關於'));
    if (it) it.click();
    return !!it;
  })()`);
  const about = await poll(
    "settings about tab",
    `(() => { const t = document.body.innerText; const i = t.indexOf('軟體更新'); return i >= 0 ? t.slice(Math.max(0, i - 200), i + 400) : null; })()`,
    15000,
  );
  check("settings About shows dev-build updates disabled note", about.includes("開發版本不提供更新"), about.replace(/\n/g, " | ").slice(0, 200));
  const displayVersion = `${info?.version ?? ""}-${info?.gitHash ?? ""}`;
  const versionShown = await exec(
    `return document.body.innerText.includes(${JSON.stringify(displayVersion)});`,
  );
  check("settings shows display version with git hash suffix", versionShown === true, displayVersion);
  const checkButtons = await exec(
    `return [...document.querySelectorAll('button')].filter(b => b.textContent.includes('檢查更新')).length;`,
  );
  check("no check-for-updates button in dev settings", checkButtons === 0, `count=${checkButtons}`);

  // 6. Screenshot evidence via the bridge.
  const shot = await send("capture_native_screenshot", { format: "png" });
  const dataUrl =
    typeof shot.data?.dataUrl === "string"
      ? shot.data.dataUrl
      : typeof shot.data === "string"
        ? shot.data
        : "";
  const b64 = dataUrl.includes(",") ? dataUrl.split(",").slice(1).join(",") : dataUrl;
  if (shot.success && b64.length > 1000) {
    writeFileSync(shotOut, Buffer.from(b64, "base64"));
    check("screenshot captured", true, shotOut);
  } else {
    check("screenshot captured", false, JSON.stringify(shot).slice(0, 300));
  }
} catch (e) {
  check("e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
} finally {
  try {
    ws?.close();
  } catch {}
  if (app) {
    try {
      execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" });
    } catch {
      app.kill();
    }
  }
}

clearTimeout(watchdog);
console.log(failures === 0 ? "E2E RESULT: PASS" : `E2E RESULT: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
