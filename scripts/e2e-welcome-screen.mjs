// E2E verification for the welcome screen, against the real app through its
// bundled Tauri MCP bridge (tauri-plugin-mcp-bridge, ws://127.0.0.1:9223).
// Drives the real UI via execute_js DOM clicks — no OS mouse involved.
//
// Isolated fixture: temp folder with sngtoo.json (language zh-TW,
// restoreSessionOnLaunch: false, one recent .sngtoo file) and a placeholder
// engine, so the run does not depend on the repo's local sngtoo.json.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); `tauri dev` builds also need vite on :1420
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (selectors match zh-TW labels)
// Usage: node scripts/e2e-welcome-screen.mjs [screenshotOut]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, writeFixtureConfig,
} from "./e2e-harness.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fixture = createFixtureDir("welcome");
const recentPath = join(fixture, "welcome-recent.sngtoo");
writeFileSync(recentPath, JSON.stringify({
  format: "sngtoo",
  version: 1,
  savedAt: "2026-01-01T00:00:00.000Z",
  mode: "create",
  modelName: "",
  modelKey: "",
  prompt: "e2e recent file",
  negativePrompt: "lowres, bad anatomy",
  width: 512,
  height: 512,
  steps: 8,
  cfgScale: 7,
  seed: 424242,
  batchCount: 1,
  previewMode: "proj",
}, null, 2));
writeFixtureConfig(fixture, {
  recentFiles: [recentPath],
  restoreSessionOnLaunch: false,
  mcpEnabled: false,
  previewMode: "none",
});

const shotOut = process.argv[2] ?? artifactPath("e2e-welcome-screen.png");
const app = await launchApp({ label: "welcome", cwd: fixture, cleanupDir: fixture });

try {
  const welcomeVisible = `(() => {
    const txt = document.body.innerText;
    return txt.includes('新增檔案') && txt.includes('開啟…') && txt.includes('最近開啟…');
  })()`;
  const menuBarLabels = `(() => {
    return [...document.querySelectorAll('header button[data-menu]')].map(b => b.textContent.trim());
  })()`;
  const workspaceVisible = `(() => {
    const tab = document.querySelector('[role=tab]');
    const txt = document.body.innerText;
    return !!tab && txt.includes('文生圖') && !txt.includes('最近開啟…');
  })()`;
  const closeTab = async () => {
    await app.exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
    await sleep(400);
    const hadPrompt = await app.exec(`return document.body.innerText.includes('要儲存變更嗎？');`);
    if (hadPrompt) await app.clickButton("不要儲存");
    return hadPrompt;
  };

  // 1. Launch lands on the welcome screen with no untitled document.
  await app.poll("welcome screen ready", `(() => {
    const txt = document.body.innerText;
    return !!window.__TAURI_INTERNALS__?.invoke && txt.includes('新增檔案') && txt.includes('最近開啟…') && document.querySelectorAll('section button').length >= 1;
  })()`, 30000);
  const launchState = await app.exec(`(() => {
    const txt = document.body.innerText;
    const section = [...document.querySelectorAll('h2')].find(h => h.textContent.trim() === '最近開啟…');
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
  app.check("launch shows welcome screen without tabs", launchState.tabs === 0, JSON.stringify({ tabs: launchState.tabs }));
  app.check("no untitled document or mode rail is created", !launchState.hasUntitled && !launchState.hasModeRail);
  app.check("restore loading state is not shown when restore is disabled", launchState.restoreLoading === false);
  app.check(
    "welcome lists the fixture recent .sngtoo file",
    launchState.recent.length === 1 && launchState.recent[0].title === recentPath && launchState.recent[0].name === "welcome-recent.sngtoo",
    JSON.stringify(launchState.recent),
  );
  app.check("welcome menu bar only shows File and Help", JSON.stringify(launchState.menu) === JSON.stringify(["檔案", "說明"]), JSON.stringify(launchState.menu));

  // Screenshot evidence of the welcome screen.
  const shotOk = await app.captureScreenshot(shotOut);
  app.check("welcome screenshot captured", shotOk, shotOut);

  // 2. File menu on welcome disables document-only actions and hosts Settings.
  await app.clickButton("檔案");
  await app.poll("file menu open", `return !!document.querySelector('[role=menu]');`, 5000);
  const fileMenu = await app.exec(`(() => {
    const menu = document.querySelector('[role=menu]');
    if (!menu) return null;
    return [...menu.querySelectorAll('button')].map(b => ({ text: b.textContent.replace(/\\s+/g, ' ').trim(), disabled: b.disabled }));
  })()`);
  const saveItem = fileMenu?.find((i) => i.text.startsWith("儲存") && !i.text.startsWith("另存"));
  const saveAsItem = fileMenu?.find((i) => i.text.startsWith("另存新檔"));
  const settingsItem = fileMenu?.find((i) => i.text.startsWith("設定"));
  app.check(
    "File menu on welcome disables Save / Save As",
    !!fileMenu && saveItem?.disabled === true && saveAsItem?.disabled === true,
    JSON.stringify({ saveItem, saveAsItem }),
  );
  app.check("File menu contains Settings", !!settingsItem && settingsItem.disabled === false, JSON.stringify(settingsItem));
  await app.dispatchKey({ key: "Escape" });
  await app.poll("file menu closed", `return !document.querySelector('[role=menu]');`, 5000);

  // 3. Settings keeps the restore-session toggle (off in this test config).
  await app.openSettings(null);
  await app.poll("settings opened", `return document.body.innerText.includes('介面語言');`, 10000);
  const restoreToggle = await app.exec(`(() => {
    const sw = document.querySelector('button[role="switch"][aria-label="開啟程式時還原上次的工作"]');
    return sw ? { checked: sw.getAttribute('aria-checked'), section: document.body.innerText.includes('啟動') } : null;
  })()`);
  app.check(
    "Settings keeps the restore-session toggle",
    restoreToggle?.section === true && restoreToggle?.checked === "false",
    JSON.stringify(restoreToggle),
  );
  await app.dispatchKey({ key: "Escape" });
  await app.poll(
    "settings closed",
    `return ![...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '設定');`,
    10000,
  );

  // 4. Opening a recent file enters the original workspace.
  const firstRecent = await app.exec(`return [...document.querySelectorAll('section button')][0]?.title ?? '';`);
  await app.exec(`document.querySelector('section button')?.click(); return true;`);
  await app.poll("workspace after opening recent file", workspaceVisible, 20000);
  const openedState = await app.exec(`(() => {
    const tab = document.querySelector('[role=tab]');
    return { tabText: tab?.textContent ?? '', selected: tab?.getAttribute('aria-selected'), menu: ${menuBarLabels} };
  })()`);
  app.check(
    "recent file opens into workspace with its tab",
    openedState.selected === "true" && openedState.tabText.includes(firstRecent.split(/[\\\\/]/).pop().replace(/\\.sngtoo$/i, "")),
    JSON.stringify({ firstRecent, tabText: openedState.tabText }),
  );
  app.check(
    "workspace restores full menu bar",
    JSON.stringify(openedState.menu) === JSON.stringify(["檔案", "編輯", "檢視", "說明"]),
    JSON.stringify(openedState.menu),
  );

  // 5. Closing the last tab returns to the welcome screen.
  const closePrompt = await closeTab();
  app.check("clean recent file closes without a save prompt", closePrompt === false, JSON.stringify({ closePrompt }));
  await app.poll("welcome after closing last tab", welcomeVisible, 10000);

  // 6. "新增檔案" enters workspace with an untitled tab, then closes back to welcome.
  await app.clickButton("新增檔案", { exact: false });
  await app.poll("untitled workspace after New file", `(() => { const tab = document.querySelector('[role=tab]'); return !!tab && tab.textContent.includes('未命名.sngtoo'); })()`, 10000);
  const newState = await app.exec(`(() => {
    const tab = document.querySelector('[role=tab]');
    return { tabs: document.querySelectorAll('[role=tab]').length, selected: tab?.getAttribute('aria-selected'), menu: ${menuBarLabels} };
  })()`);
  app.check(
    "New file creates one untitled tab in the original workspace",
    newState.tabs === 1 && newState.selected === "true" && JSON.stringify(newState.menu) === JSON.stringify(["檔案", "編輯", "檢視", "說明"]),
    JSON.stringify(newState),
  );
  const newClosePrompt = await closeTab();
  app.check("fresh untitled file closes without a save prompt", newClosePrompt === false, JSON.stringify({ newClosePrompt }));
  await app.poll("welcome after closing new file", welcomeVisible, 10000);

  // 7. Ctrl+N works from the welcome screen (guarded shortcuts behave).
  await app.dispatchKey({ key: "n", code: "KeyN", ctrlKey: true });
  await app.poll("untitled workspace after Ctrl+N", `(() => { const tab = document.querySelector('[role=tab]'); return !!tab && tab.textContent.includes('未命名.sngtoo'); })()`, 10000);
  app.check("Ctrl+N creates a file from welcome", true);
  await closeTab();
  await app.poll("welcome after closing Ctrl+N file", welcomeVisible, 10000);

  // 8. Reopening the last closed tab from welcome still works.
  await app.dispatchKey({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await app.poll("workspace after reopening closed tab", workspaceVisible, 10000);
  const reopenedText = await app.exec(`return document.querySelector('[role=tab]')?.textContent ?? '';`);
  app.check("Ctrl+Shift+T reopens the closed tab from welcome", reopenedText.includes("未命名.sngtoo"), JSON.stringify(reopenedText));
  await closeTab();
  await app.poll("welcome after closing reopened tab", welcomeVisible, 10000);

  // 9. Shortcuts that need a document are ignored on welcome.
  await app.dispatchKey({ key: "w", code: "KeyW", ctrlKey: true });
  await app.dispatchKey({ key: "s", code: "KeyS", ctrlKey: true });
  await app.dispatchKey({ key: "z", code: "KeyZ", ctrlKey: true });
  await sleep(300);
  const stillWelcome = await app.exec(welcomeVisible);
  app.check("document-only shortcuts do nothing on welcome", stillWelcome === true);
} catch (e) {
  app.check("welcome e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
}

finish(app, "welcome");
