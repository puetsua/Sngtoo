// E2E verification for the welcome screen, against the real app through its
// bundled Tauri MCP bridge (tauri-plugin-mcp-bridge, ws://127.0.0.1:9223).
// Drives the real UI via execute_js DOM clicks — no OS mouse involved.
//
// Prerequisites:
//   - vite dev server serving the frontend on :1420 (`npm run dev`)
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP to another build, started from a folder whose
//     sngtoo.json has language zh-TW, restoreSessionOnLaunch: false, and at
//     least one recent .sngtoo file)
//   - app UI language zh-TW (selectors match zh-TW labels)
//   - no other Sngtoo instance running (single-instance plugin)
// Usage: node scripts/e2e-welcome-screen.mjs [screenshotOut]
import { execSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const appExe =
  process.env.SNGTOO_E2E_APP ?? join(repoRoot, "src-tauri", "target", "debug", "sngtoo.exe");
const shotOut = process.argv[2] ?? join(repoRoot, "e2e-welcome-screen.png");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ? ${detail}` : ""}`);
  if (!ok) failures++;
};

const overallTimeoutMs = Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 2 * 60 * 1000);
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
  app = spawn(appExe, [], { cwd: repoRoot, stdio: "ignore" });
  for (let i = 0; i < 40 && !ws; i++) {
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
    const id = `e2e-welcome-${++seq}`;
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
      await sleep(300);
    }
    throw new Error(`timeout waiting for ${name}`);
  };
  const clickButton = async (text, { exact = true } = {}) => {
    const ok = await exec(`(() => {
      const btns = [...document.querySelectorAll('button')];
      const b = btns.find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`enabled button not found: ${text}`);
  };
  const dispatchKey = (init) =>
    exec(`(() => {
      const e = new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, ${JSON.stringify(init)}));
      window.dispatchEvent(e);
      return true;
    })()`);

  const welcomeVisible = `(() => {
    const txt = document.body.innerText;
    return txt.includes('新增檔案') && txt.includes('開啟 .sngtoo...') && txt.includes('最近開啟的檔案');
  })()`;
  const welcomeReady = `(() => {
    const txt = document.body.innerText;
    return !!window.__TAURI_INTERNALS__?.invoke && txt.includes('新增檔案') && txt.includes('最近開啟的檔案') && document.querySelectorAll('section button').length >= 1;
  })()`;
  const workspaceVisible = `(() => {
    const tab = document.querySelector('[role=tab]');
    return !!tab && document.body.innerText.includes('文生圖') && !document.body.innerText.includes('最近開啟的檔案');
  })()`;
  const menuBarLabels = `(() => {
    const bar = document.querySelector('header')?.nextElementSibling;
    return bar ? [...bar.querySelectorAll('button')].map(b => b.textContent.trim()) : [];
  })()`;

  // 1. Launch lands on the welcome screen with no untitled document.
  await poll("welcome screen ready", welcomeReady, 30000);
  const launchState = await exec(`(() => {
    const txt = document.body.innerText;
    const section = [...document.querySelectorAll('h2')].find(h => h.textContent.trim() === '最近開啟的檔案');
    const rows = section ? [...section.nextElementSibling.querySelectorAll('button')] : [];
    return {
      tabs: document.querySelectorAll('[role=tab]').length,
      hasUntitled: txt.includes('未命名.sngtoo'),
      hasModeRail: txt.includes('文生圖'),
      restoreLoading: !!document.querySelector('[data-restore-loading]'),
      recent: rows.map(r => ({ name: r.querySelector('span > span')?.textContent?.trim() ?? '', title: r.title })),
      menu: ${menuBarLabels},
    };
  })()`);
  check("launch shows welcome screen without tabs", launchState.tabs === 0, JSON.stringify({ tabs: launchState.tabs }));
  check("no untitled document or mode rail is created", !launchState.hasUntitled && !launchState.hasModeRail);
  check("restore loading state is not shown when restore is disabled", launchState.restoreLoading === false);
  check("welcome lists recent .sngtoo files", launchState.recent.length >= 1 && launchState.recent.every((r) => r.title.toLowerCase().endsWith(".sngtoo")), JSON.stringify(launchState.recent.slice(0, 2)));
  check("welcome menu bar only shows File and Settings", JSON.stringify(launchState.menu) === JSON.stringify(["檔案", "設定"]), JSON.stringify(launchState.menu));

  // Screenshot evidence of the welcome screen.
  const shot = await send("capture_native_screenshot", { format: "png" });
  const dataUrl = typeof shot.data?.dataUrl === "string" ? shot.data.dataUrl : typeof shot.data === "string" ? shot.data : "";
  const b64 = dataUrl.includes(",") ? dataUrl.split(",").slice(1).join(",") : dataUrl;
  if (shot.success && b64.length > 1000) {
    writeFileSync(shotOut, Buffer.from(b64, "base64"));
    check("welcome screenshot captured", true, shotOut);
  } else {
    check("welcome screenshot captured", false, JSON.stringify(shot).slice(0, 300));
  }

  // 2. File menu on welcome disables document-only actions.
  await clickButton("檔案");
  await sleep(150);
  const fileMenu = await exec(`(() => {
    const menu = document.querySelector('[role=menu]');
    if (!menu) return null;
    return [...menu.querySelectorAll('button')].map(b => ({ text: b.textContent.replace(/\\s+/g, ' ').trim(), disabled: b.disabled }));
  })()`);
  const saveItem = fileMenu?.find((i) => i.text.startsWith("儲存") && !i.text.startsWith("另存"));
  const saveAsItem = fileMenu?.find((i) => i.text.startsWith("另存新檔"));
  check("File menu on welcome disables Save / Save As", !!fileMenu && saveItem?.disabled === true && saveAsItem?.disabled === true, JSON.stringify({ saveItem, saveAsItem }));
  await dispatchKey({ key: "Escape" });
  await sleep(150);

  // 3. Settings keeps the restore-session toggle (off in this test config).
  await clickButton("設定");
  await poll("settings opened", `return document.body.innerText.includes('介面語言');`, 10000);
  const restoreToggle = await exec(`(() => {
    const sw = document.querySelector('button[role="switch"][aria-label="開啟程式時還原上次的工作"]');
    return sw ? { checked: sw.getAttribute('aria-checked'), section: document.body.innerText.includes('啟動') } : null;
  })()`);
  check(
    "Settings keeps the restore-session toggle",
    restoreToggle?.section === true && restoreToggle?.checked === "false",
    JSON.stringify(restoreToggle),
  );
  await dispatchKey({ key: "Escape" });
  await poll("settings closed", `return !document.body.innerText.includes('介面語言');`, 10000);

  // 4. Opening a recent file enters the original workspace.
  const firstRecent = await exec(`return [...document.querySelectorAll('section button')][0]?.title ?? '';`);
  await exec(`document.querySelector('section button')?.click(); return true;`);
  await poll("workspace after opening recent file", workspaceVisible, 20000);
  const openedState = await exec(`(() => {
    const tab = document.querySelector('[role=tab]');
    return { tabText: tab?.textContent ?? '', selected: tab?.getAttribute('aria-selected'), menu: ${menuBarLabels} };
  })()`);
  check("recent file opens into workspace with its tab", openedState.selected === "true" && openedState.tabText.includes(firstRecent.split(/[\\\\/]/).pop().replace(/\\.sngtoo$/i, "")), JSON.stringify({ firstRecent, tabText: openedState.tabText }));
  check("workspace restores full menu bar", JSON.stringify(openedState.menu) === JSON.stringify(["檔案", "編輯", "設定"]), JSON.stringify(openedState.menu));

  // 5. Closing the last tab returns to the welcome screen.
  await exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
  await sleep(400);
  const closePrompt = await exec(`return document.body.innerText.includes('要儲存變更嗎？');`);
  if (closePrompt) {
    check("clean recent file closes without a save prompt", false);
    await clickButton("不要儲存");
  } else {
    check("clean recent file closes without a save prompt", true);
  }
  await poll("welcome after closing last tab", welcomeVisible, 10000);

  // 6. "新增檔案" enters workspace with an untitled tab, then closes back to welcome.
  await clickButton("新增檔案", { exact: false });
  await poll("untitled workspace after New file", `(() => { const tab = document.querySelector('[role=tab]'); return !!tab && tab.textContent.includes('未命名.sngtoo'); })()`, 10000);
  const newState = await exec(`(() => {
    const tab = document.querySelector('[role=tab]');
    return { tabs: document.querySelectorAll('[role=tab]').length, selected: tab?.getAttribute('aria-selected'), menu: ${menuBarLabels} };
  })()`);
  check("New file creates one untitled tab in the original workspace", newState.tabs === 1 && newState.selected === "true" && JSON.stringify(newState.menu) === JSON.stringify(["檔案", "編輯", "設定"]), JSON.stringify(newState));
  await exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
  await sleep(400);
  const newClosePrompt = await exec(`return document.body.innerText.includes('要儲存變更嗎？');`);
  if (newClosePrompt) {
    check("fresh untitled file closes without a save prompt", false);
    await clickButton("不要儲存");
  } else {
    check("fresh untitled file closes without a save prompt", true);
  }
  await poll("welcome after closing new file", welcomeVisible, 10000);

  // 7. Ctrl+N works from the welcome screen (guarded shortcuts behave).
  await dispatchKey({ key: "n", code: "KeyN", ctrlKey: true });
  await poll("untitled workspace after Ctrl+N", `(() => { const tab = document.querySelector('[role=tab]'); return !!tab && tab.textContent.includes('未命名.sngtoo'); })()`, 10000);
  check("Ctrl+N creates a file from welcome", true);
  await exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
  await sleep(400);
  if (await exec(`return document.body.innerText.includes('要儲存變更嗎？');`)) {
    await clickButton("不要儲存");
  }
  await poll("welcome after closing Ctrl+N file", welcomeVisible, 10000);

  // 8. Reopening the last closed tab from welcome still works.
  await dispatchKey({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await poll("workspace after reopening closed tab", workspaceVisible, 10000);
  const reopenedText = await exec(`return document.querySelector('[role=tab]')?.textContent ?? '';`);
  check("Ctrl+Shift+T reopens the closed tab from welcome", reopenedText.includes("未命名.sngtoo"), JSON.stringify(reopenedText));
  await exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
  await sleep(400);
  if (await exec(`return document.body.innerText.includes('要儲存變更嗎？');`)) {
    await clickButton("不要儲存");
  }
  await poll("welcome after closing reopened tab", welcomeVisible, 10000);

  // 9. Shortcuts that need a document are ignored on welcome.
  await dispatchKey({ key: "w", code: "KeyW", ctrlKey: true });
  await dispatchKey({ key: "s", code: "KeyS", ctrlKey: true });
  await dispatchKey({ key: "z", code: "KeyZ", ctrlKey: true });
  await sleep(300);
  const stillWelcome = await exec(welcomeVisible);
  check("document-only shortcuts do nothing on welcome", stillWelcome === true);
} catch (e) {
  check("welcome e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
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
