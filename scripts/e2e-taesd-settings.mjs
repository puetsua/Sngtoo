// E2E verification for TAESD preview model status and download guidance
// (#122/#129), through the Tauri MCP bridge.
//
// Isolated fixture: temp folder with sngtoo.json, a model directory whose
// vae_approx/ contains one installed TAESD (sd1) file, and previewMode="tae"
// so the missing-TAESD hint in Params is shown. No engine/GPU/network is
// needed: backend catalog/invalid-id paths are checked without downloading.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); `tauri dev` builds also need vite on :1420
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture config sets language zh-TW)
// Usage: node scripts/e2e-taesd-settings.mjs [screenshotOut]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

const fixture = createFixtureDir("taesd");
const modelsDir = join(fixture, "models");
const vaeApproxDir = join(modelsDir, "vae_approx");
mkdirSync(vaeApproxDir, { recursive: true });
// Catalog only matches file names: `taesd.safetensors` marks SD 1.x installed.
writeFileSync(join(vaeApproxDir, "taesd.safetensors"), "");
const cfg = writeFixtureConfig(fixture, {
  modelDirs: [modelsDir],
  previewMode: "tae",
});
const shotOut = process.argv[2] ?? artifactPath("e2e-taesd-settings.png");
const app = await launchApp({ label: "taesd-settings", cwd: fixture, cleanupDir: fixture });
void cfg;

try {
  await waitForAppReady(app);

  // 1. Params tab shows TAESD preview selected and the missing-TAESD hint.
  await app.clickButton("參數");
  await app.poll(
    "params tab preview mode",
    `return [...document.querySelectorAll('select')].some(s => s.getAttribute('aria-label') === '即時預覽' && s.value === 'tae');`,
    5000,
  );
  const paramsState = await app.exec(`(() => {
    const sel = [...document.querySelectorAll('select')].find(s => s.getAttribute('aria-label') === '即時預覽');
    const text = document.body.innerText;
    return {
      previewMode: sel?.value ?? null,
      hintShown: text.includes('此模型尚無 TAESD') && text.includes('vae_approx/') && text.includes('設定 → 路徑'),
      hasSettingsLink: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '設定'),
    };
  })()`);
  app.check(
    "Params keeps TAESD preview mode selected from config",
    paramsState.previewMode === "tae",
    JSON.stringify({ previewMode: paramsState.previewMode }),
  );
  app.check(
    "missing-TAESD hint points to vae_approx/ and Settings → Paths",
    paramsState.hintShown === true,
    JSON.stringify({ hintShown: paramsState.hintShown, hasSettingsLink: paramsState.hasSettingsLink }),
  );

  // 2. Settings → Paths lists all TAESD variants with installed state and download guidance.
  await app.openSettings("路徑");
  await app.poll(
    "TAESD section loaded",
    `return document.querySelector('[role=dialog]')?.innerText.includes('TAESD 預覽模型') && document.querySelector('[role=dialog]')?.innerText.includes(${JSON.stringify(join(modelsDir, "vae_approx"))});`,
    15000,
  );
  const taesdSection = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    const section = [...(dlg?.querySelectorAll('section') ?? [])].find(s => s.innerText.includes('TAESD 預覽模型'));
    if (!section) return null;
    const rows = [...(section.querySelectorAll(':scope > div.divide-y > div') ?? [])];
    const rowInfo = (name) => {
      const row = rows.find(d => (d.innerText ?? '').includes(name));
      if (!row) return null;
      return {
        text: row.innerText,
        installed: row.innerText.includes('已安裝'),
        downloadButton: [...row.querySelectorAll('button')].some(b => b.textContent.trim() === '下載'),
      };
    };
    return {
      text: section.innerText,
      sd1: rowInfo('TAESD · SD 1.x'),
      sdxl: rowInfo('TAESD · SDXL'),
      sd3: rowInfo('TAESD · SD 3'),
      flux1: rowInfo('TAESD · FLUX.1'),
      flux2: rowInfo('TAESD · FLUX.2'),
      wan: rowInfo('Anima / Qwen Image 專用 TAESD · Wan 2.1'),
      openFolderButtons: [...section.querySelectorAll('button')].filter(b => b.textContent.trim() === '開啟資料夾').length,
      rows: rows.length,
    };
  })()`);
  app.check(
    "Paths TAESD section lists Wan/Anima and SD1/SDXL/SD3/FLUX.1/FLUX.2 variants",
    !!taesdSection &&
      taesdSection.text.includes("Anima / Qwen Image 專用 TAESD · Wan 2.1") &&
      taesdSection.text.includes("TAESD · SD 1.x") &&
      taesdSection.text.includes("TAESD · SDXL") &&
      taesdSection.text.includes("TAESD · SD 3") &&
      taesdSection.text.includes("TAESD · FLUX.1") &&
      taesdSection.text.includes("TAESD · FLUX.2"),
    JSON.stringify(taesdSection?.text.slice(0, 400)),
  );
  app.check(
    "installed TAESD file (sd1) shows Installed and no Download button",
    taesdSection?.sd1?.installed === true && taesdSection?.sd1?.downloadButton === false,
    JSON.stringify(taesdSection?.sd1),
  );
  app.check(
    "missing TAESD variants show Download guidance buttons",
    ["sdxl", "sd3", "flux1", "flux2", "wan"].every((k) => taesdSection?.[k]?.downloadButton === true && taesdSection?.[k]?.installed === false),
    JSON.stringify(Object.fromEntries(["sdxl", "sd3", "flux1", "flux2", "wan"].map((k) => [k, taesdSection?.[k] && { installed: taesdSection[k].installed, download: taesdSection[k].downloadButton }]))),
  );
  app.check(
    "TAESD section shows its target folder and Open folder button",
    taesdSection?.text.includes(join(modelsDir, "vae_approx")) && taesdSection.openFolderButtons >= 1,
    JSON.stringify({ openFolderButtons: taesdSection?.openFolderButtons }),
  );

  // 3. Backend catalog and error guidance (invalid id avoids any network access).
  await app.exec(`window.__e2eTaesd = undefined;
    window.__TAURI_INTERNALS__.invoke('get_taesd_models').then(v => { window.__e2eTaesd = v; }).catch(e => { window.__e2eTaesd = { error: String(e) }; });
    return true;`);
  const catalog = await app.poll("get_taesd_models result", `return window.__e2eTaesd ?? null;`, 10000);
  const byId = Object.fromEntries((catalog?.models ?? []).map((m) => [m.id, m.installed]));
  app.check(
    "get_taesd_models reports 6 variants with sd1 installed and the rest missing",
    catalog?.dir === join(modelsDir, "vae_approx") &&
      Object.keys(byId).length === 6 &&
      byId.sd1 === true && byId.sdxl === false && byId.sd3 === false && byId.flux1 === false && byId.flux2 === false && byId.wan === false,
    JSON.stringify({ dir: catalog?.dir, byId }),
  );
  await app.exec(`window.__e2eTaesdBad = undefined;
    window.__TAURI_INTERNALS__.invoke('download_taesd_model', { id: 'bogus' })
      .then(v => { window.__e2eTaesdBad = { ok: true, v }; })
      .catch(e => { window.__e2eTaesdBad = { ok: false, e: String(e) }; });
    return true;`);
  const badDownload = await app.poll("unknown TAESD id result", `return window.__e2eTaesdBad ?? null;`, 10000);
  app.check(
    "unknown TAESD model id is rejected before any download",
    badDownload?.ok === false && /Unknown TAESD model/i.test(badDownload?.e ?? ""),
    JSON.stringify(badDownload),
  );

  // 4. Scroll to the TAESD section and capture screenshot evidence.
  await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    const scroller = dlg?.querySelector('.overflow-y-auto');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    return !!scroller;
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  const shotOk = await app.captureScreenshot(shotOut);
  app.check("TAESD settings screenshot captured", shotOk, shotOut);
} catch (e) {
  app.check("TAESD settings e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
}

finish(app, "taesd-settings");
