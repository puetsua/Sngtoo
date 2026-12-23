// Shared helpers for the Sngtoo end-to-end scripts.
//
// Most flows run against an isolated fixture directory that holds its own
// sngtoo.json, fake `engine/sd-server.exe` placeholder (so the real backend
// resolves the fixture as its base dir without needing a GPU), model folders,
// outputs folder and cache. The debug app is driven through its bundled Tauri
// MCP bridge (tauri-plugin-mcp-bridge, ws://127.0.0.1:9223) using execute_js
// DOM clicks — no OS mouse or keyboard input is used.
import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
export const defaultAppExe =
  process.env.SNGTOO_E2E_APP ?? join(repoRoot, "src-tauri", "target", "debug", "sngtoo.exe");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1x1 transparent PNG used for sidecar/custom cover fixtures.
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

export function artifactPath(name) {
  const dir = process.env.SNGTOO_E2E_OUT_DIR || repoRoot;
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
}

export function createFixtureDir(prefix) {
  return mkdtempSync(join(tmpdir(), `sngtoo-e2e-${prefix}-`));
}

export function writeFixtureConfig(dir, overrides = {}) {
  const config = {
    engineDir: join(dir, "engine"),
    modelDirs: [],
    upscalerDir: join(dir, "upscalers"),
    embdDir: join(dir, "embeddings"),
    outputDir: join(dir, "outputs"),
    filenameTemplate: "{date}/{seq:5d}_{seed}",
    saveIntermediateImages: false,
    restoreSessionOnLaunch: false,
    language: "zh-TW",
    uiScale: 1,
    port: 17860,
    mcpEnabled: false,
    mcpPort: 17861,
    extraArgs: [],
    offloadToCpu: false,
    vaeOnCpu: false,
    clipOnCpu: false,
    flashAttn: true,
    vaeTiling: false,
    loraFavorites: [],
    loraRecent: [],
    loraCovers: {},
    civitaiEnabled: false,
    recentFiles: [],
    sidebarWidth: 480,
    filmstripCollapsed: false,
    mergedPreviewOnly: false,
    loraBrowserLeftOpen: true,
    loraBrowserRightOpen: true,
    previewMode: "proj",
    ...overrides,
  };
  mkdirSync(dir, { recursive: true });
  // AppConfig::resolve_base_dir treats a folder with engine/sd-server.exe as
  // the config root. Always create the placeholder under the fixture itself
  // (never inside an overridden real engineDir), so the fixture is chosen as
  // the base dir; spawning it fails immediately unless engineDir points at a
  // real engine (used by the live generation script).
  mkdirSync(join(dir, "engine"), { recursive: true });
  writeFileSync(join(dir, "engine", "sd-server.exe"), "");
  mkdirSync(config.outputDir, { recursive: true });
  if (config.engineDir !== join(dir, "engine")) mkdirSync(config.engineDir, { recursive: true });
  writeFileSync(join(dir, "sngtoo.json"), JSON.stringify(config, null, 2));
  return config;
}

// Minimal safetensors header-only file: Sngtoo only reads __metadata__ when
// indexing LoRAs, so no tensor payload is required for index/browser fixtures.
export function writeLoraFixture(filePath, metadata = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const header = Buffer.from(JSON.stringify({ __metadata__: metadata }), "utf8");
  const out = Buffer.alloc(8 + header.length);
  out.writeBigUInt64LE(BigInt(header.length), 0);
  header.copy(out, 8);
  writeFileSync(filePath, out);
}

async function tryConnectBridge() {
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

export async function launchApp({
  label = "e2e",
  exe = defaultAppExe,
  cwd = repoRoot,
  reuseExistingApp = false,
  timeoutMs = Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 4 * 60 * 1000),
  cleanupDir = null,
} = {}) {
  let failures = 0;
  const check = (name, ok, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures++;
  };

  let ws = await tryConnectBridge();
  let app = null;
  if (ws && !reuseExistingApp) {
    try { ws.close(); } catch { /* ignore */ }
    throw new Error("Another Sngtoo instance is already exposing the Tauri MCP bridge (9223); close it before running fixture e2e tests.");
  }
  if (!ws) {
    if (!existsSync(exe)) throw new Error(`debug app binary not found: ${exe} (build it or set SNGTOO_E2E_APP)`);
    app = spawn(exe, [], { cwd, stdio: "ignore" });
    for (let i = 0; i < 60 && !ws; i++) {
      await sleep(1000);
      ws = await tryConnectBridge();
    }
    if (!ws) {
      try { execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" }); } catch { app.kill(); }
      throw new Error("Tauri MCP bridge (9223) never came up");
    }
  }

  const watchdog = setTimeout(() => {
    console.log(`FAIL ${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
    if (app) {
      try { execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" }); } catch { app.kill(); }
    }
    process.exit(1);
  }, timeoutMs);

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (command, args = {}) => {
    const id = `${label}-${++seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`bridge send timed out: ${command}`));
      }, 20000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      ws.send(JSON.stringify({ id, command, args }));
    });
  };
  const exec = async (script) => {
    const r = await send("execute_js", { script });
    if (r.success === false) throw new Error(`${r.error ?? "execute_js failed"} :: ${String(script).replace(/\s+/g, " ").slice(0, 160)}`);
    return r.data ?? null;
  };
  // On a cold CI runner the WebView can take a few seconds before the bridge
  // can resolve the main window; wait until execute_js actually answers.
  let bridgeReady = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await send("execute_js", { script: "return true;" });
      if (r.success !== false) { bridgeReady = true; break; }
    } catch { /* retry */ }
    await sleep(500);
  }
  if (!bridgeReady) throw new Error("app window 'main' never became available to the Tauri MCP bridge");
  const poll = async (name, script, pollTimeoutMs = 30000) => {
    const t0 = Date.now();
    let lastErr = null;
    while (Date.now() - t0 < pollTimeoutMs) {
      try {
        const v = await (typeof script === "function" ? script() : exec(script));
        if (v) return v;
      } catch (e) {
        lastErr = e;
      }
      await sleep(300);
    }
    throw lastErr ?? new Error(`timeout waiting for ${name}`);
  };
  const clickButton = async (text, { exact = true } = {}) => {
    const ok = await exec(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`enabled button not found: ${text}`);
  };
  const clickByAria = async (ariaLabel) => {
    const ok = await exec(`(() => {
      const b = document.querySelector(${JSON.stringify(`[aria-label=${JSON.stringify(ariaLabel)}]`)});
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`enabled control not found: ${ariaLabel}`);
  };
  const clickDialogButton = async (text, { exact = true } = {}) => {
    const ok = await exec(`(() => {
      const scopes = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')];
      for (const scope of scopes.reverse()) {
        const b = [...scope.querySelectorAll('button')].find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
        if (b && !b.disabled) { b.click(); return true; }
      }
      return false;
    })()`);
    if (!ok) throw new Error(`enabled dialog button not found: ${text}`);
    await sleep(150);
  };
  const clickMenuItem = async (text, { exact = false } = {}) => {
    const ok = await exec(`(() => {
      const items = [...document.querySelectorAll('[role=menuitem]')];
      const b = items.find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.trim().startsWith(${JSON.stringify(text)})`});
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`enabled menu item not found: ${text}`);
  };
  const openSettings = async (tabLabel = "一般") => {
    await clickButton("檔案");
    await poll("file menu", `return !!document.querySelector('[role=menu]');`, 5000);
    await clickMenuItem("設定");
    await poll("settings dialog", `return [...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '設定');`, 10000);
    if (tabLabel) {
      const ok = await exec(`(() => {
        const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
        const b = dlg && [...dlg.querySelectorAll('nav button')].find(x => x.textContent.trim() === ${JSON.stringify(tabLabel)});
        if (!b) return false;
        b.click();
        return true;
      })()`);
      if (!ok) throw new Error(`settings tab not found: ${tabLabel}`);
      await sleep(250);
    }
  };
  // Set a React-controlled input/textarea/select by aria-label or CSS selector
  // using the native value setter so React's onChange fires.
  const setControl = async ({ ariaLabel = null, selector = null, value, blur = true }) => {
    const ok = await exec(`(() => {
      const root = document.querySelector('[role=alertdialog]') ?? [...document.querySelectorAll('[role=dialog]')].pop() ?? document;
      const el = ${ariaLabel !== null
        ? `[...root.querySelectorAll('input,textarea,select')].find(e => e.getAttribute('aria-label') === ${JSON.stringify(ariaLabel)})`
        : `root.querySelector(${JSON.stringify(selector)})`};
      if (!el || el.disabled) return false;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      ${blur ? "el.focus(); el.blur();" : ""}
      return true;
    })()`);
    if (!ok) throw new Error(`enabled control not found: ${ariaLabel ?? selector}`);
    await sleep(150);
  };
  const dispatchKey = (init) =>
    exec(`(() => {
      const e = new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, ${JSON.stringify(init)}));
      window.dispatchEvent(e);
      return true;
    })()`);
  const captureScreenshot = async (outPath) => {
    const shot = await send("capture_native_screenshot", { format: "png" });
    const dataUrl =
      typeof shot.data?.dataUrl === "string" ? shot.data.dataUrl :
      typeof shot.data === "string" ? shot.data : "";
    const b64 = dataUrl.includes(",") ? dataUrl.split(",").slice(1).join(",") : dataUrl;
    if (shot.success && b64.length > 1000) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, Buffer.from(b64, "base64"));
      return true;
    }
    return false;
  };
  const close = () => {
    clearTimeout(watchdog);
    try { ws?.close(); } catch { /* ignore */ }
    if (app) {
      try { execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" }); } catch { app.kill(); }
    }
    if (cleanupDir) {
      try { rmSync(cleanupDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };

  return {
    check, send, exec, poll, clickButton, clickByAria, clickDialogButton, clickMenuItem, openSettings,
    setControl, dispatchKey, captureScreenshot, close,
    getFailures: () => failures,
  };
}

// Common "app mounted → welcome or already restored into workspace" wait.
export async function waitForAppReady(app) {
  await app.poll(
    "app mounted",
    `return !!window.__TAURI_INTERNALS__?.invoke && (document.body.innerText.includes('新增檔案') || document.body.innerText.includes('文生圖') || document.body.innerText.includes('未命名.sngtoo'));`,
    30000,
  );
  await app.poll(
    "welcome or workspace ready",
    `(() => { const txt = document.body.innerText; return (txt.includes('文生圖') && !!document.querySelector('[role=tab]')) || (document.querySelector('[data-restore-loading]') === null && txt.includes('新增檔案')); })()`,
    60000,
  );
  const hasTab = await app.exec(`return !!document.querySelector('[role=tab]');`);
  if (!hasTab) {
    await app.clickButton("新增檔案", { exact: false });
    await app.poll(
      "workspace ready",
      `return document.body.innerText.includes('文生圖') && !!document.querySelector('[role=tab]');`,
      30000,
    );
  }
  await sleep(600);
}

export function finish(app, label) {
  const failures = app.getFailures();
  console.log(failures === 0 ? "E2E RESULT: PASS" : `${label} E2E RESULT: FAIL (${failures})`);
  app.close();
  process.exitCode = failures === 0 ? 0 : 1;
}
