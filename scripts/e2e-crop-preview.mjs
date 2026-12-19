// E2E verification for the face/hand crop preview, against the real app
// through its bundled Tauri MCP bridge (tauri-plugin-mcp-bridge, ws://127.0.0.1:9223).
// Drives the real UI via execute_js DOM clicks — no OS mouse involved.
//
// Prerequisites:
//   - vite dev server serving the frontend on :1420 (`npm run dev`)
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP to another build)
//   - at least one PNG under outputs/ (used as the detection fixture); the
//     newest PNG must contain a detectable face or hand, since the UI flow
//     selects the newest gallery item
//   - app UI language zh-TW (selectors match zh-TW labels)
//   - no other Sngtoo instance running (single-instance plugin)
// Usage: node scripts/e2e-crop-preview.mjs [fixturePng] [screenshotOut]
import { execSync, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const appExe =
  process.env.SNGTOO_E2E_APP ?? join(repoRoot, "src-tauri", "target", "debug", "sngtoo.exe");
const shotOut = process.argv[3] ?? join(repoRoot, "e2e-crop-preview.png");

function newestPng(dir) {
  let best = null;
  let bestTime = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.toLowerCase().endsWith(".png") && st.mtimeMs > bestTime) {
        best = p;
        bestTime = st.mtimeMs;
      }
    }
  };
  walk(dir);
  return best;
}
const fixture = process.argv[2] ?? newestPng(join(repoRoot, "outputs"));
if (!fixture || !existsSync(fixture)) {
  console.error("FAIL fixture — no PNG under outputs/ and no argument given");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

// --- launch app + connect to the Tauri MCP bridge ------------------------
const app = spawn(appExe, [], { cwd: repoRoot, stdio: "ignore" });

let ws = null;
async function connectBridge() {
  for (let i = 0; i < 60; i++) {
    try {
      const cand = new WebSocket("ws://127.0.0.1:9223");
      await new Promise((res, rej) => {
        cand.onopen = res;
        cand.onerror = rej;
      });
      return cand;
    } catch {
      await sleep(1000);
    }
  }
  throw new Error("Tauri MCP bridge (9223) never came up");
}

try {
  ws = await connectBridge();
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
    const id = `e2e-${++seq}`;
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
    while (Date.now() - t0 < timeoutMs) {
      const v = await exec(script);
      if (v) return v;
      await sleep(500);
    }
    throw new Error(`timeout waiting for ${name}`);
  };

  // 1. App mounted, IPC present.
  await poll(
    "app mounted",
    `return !!window.__TAURI_INTERNALS__?.invoke && document.body.innerText.includes('文生圖');`,
  );
  check("app mounted, Tauri IPC present", true);

  // 2. Backend command e2e on the fixture image.
  await exec(`window.__e2eR = undefined;
    window.__TAURI_INTERNALS__.invoke('detect_detailer_crops_cmd', { req: {
      filePath: ${JSON.stringify(fixture)},
      faceFix: { enabled: true, confidence: 0.35, denoisingStrength: 0.38, steps: 16, padding: 1.55, cropSize: 768, maxDetections: 3, promptOverride: '' },
      handFix: { enabled: true, confidence: 0.30, denoisingStrength: 0.42, steps: 18, padding: 1.75, cropSize: 768, maxDetections: 4, promptOverride: '' },
    }}).then(v => { window.__e2eR = v; }).catch(e => { window.__e2eR = { error: String(e) }; });
    return true;`);
  const backend = await poll("backend detect result", `return window.__e2eR ?? null;`, 45000);
  check(
    "backend detect_detailer_crops_cmd returns crops",
    Array.isArray(backend?.crops) && backend.crops.length >= 1,
    `result=${JSON.stringify(backend).slice(0, 400)}`,
  );

  const clickByText = async (text, { exact = false } = {}) => {
    const ok = await exec(`(() => {
      const btns = [...document.querySelectorAll('button')];
      const b = btns.find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`button not found: ${text}`);
  };
  const selectRecentImage = () =>
    exec(`(() => {
      const imgs = [...document.querySelectorAll('img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.width >= 40 && r.height >= 40 && r.top > window.innerHeight * 0.75 && r.bottom <= window.innerHeight + 4;
      });
      if (!imgs.length) return false;
      (imgs[0].closest('button') ?? imgs[0]).click();
      return true;
    })()`);
  const ensureFaceChecked = () =>
    exec(`(() => {
      const label = [...document.querySelectorAll('label')].find(l => l.textContent.includes('臉部修復'));
      const input = label?.querySelector('input[type=checkbox]');
      if (!input) return false;
      if (!input.checked) input.click();
      return input.checked;
    })()`);
  const overlayState = `(() => {
    const boxes = [...document.querySelectorAll('div')].filter(d => d.className.includes('border-dashed') && d.querySelector(':scope > span'));
    const tags = boxes.map(d => d.querySelector(':scope > span').textContent.trim());
    const hideBtn = [...document.querySelectorAll('button')].some(x => x.textContent.includes('隱藏裁切範圍'));
    return boxes.length >= 1 && tags.some(t => t === 'face' || t === 'hand') ? { boxes: boxes.length, tags, hideBtn } : null;
  })()`;
  const previewEnabled = `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('預覽裁切範圍')); return b && !b.disabled; })()`;

  // 3. Create (txt2img) mode flow.
  await clickByText("文生圖", { exact: true });
  await clickByText("增強");
  await ensureFaceChecked();
  await selectRecentImage();
  await poll("create-mode preview button enabled", previewEnabled);
  await clickByText("預覽裁切範圍");
  try {
    const found = await poll("create-mode overlay", overlayState, 45000);
    check("create mode: overlay boxes rendered, no hide button", found.hideBtn === false, JSON.stringify(found));
  } catch (e) {
    check("create mode: overlay boxes rendered, no hide button", false, String(e));
  }

  // 4. Refine mode flow.
  await clickByText("精修", { exact: true });
  await ensureFaceChecked();
  await poll("refine preview button enabled", previewEnabled);
  await clickByText("預覽裁切範圍");
  try {
    const found = await poll("refine-mode overlay", overlayState, 45000);
    check("refine mode: overlay boxes rendered, no hide button", found.hideBtn === false, JSON.stringify(found));
  } catch (e) {
    check("refine mode: overlay boxes rendered, no hide button", false, String(e));
  }

  // 5. Screenshot evidence via the bridge.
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
  try {
    execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" });
  } catch {
    app.kill();
  }
}

console.log(failures === 0 ? "E2E RESULT: PASS" : `E2E RESULT: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
