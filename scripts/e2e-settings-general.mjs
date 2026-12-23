// E2E verification for Settings → General / Paths / Engine persistence and
// the corresponding saved state, through the Tauri MCP bridge. Runs fully
// isolated against a temp fixture folder (no GPU or real engine needed):
// the fixture has its own sngtoo.json, models folder and a placeholder
// engine/sd-server.exe so AppConfig resolves the fixture as its base dir.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); a `tauri dev` build also needs the vite dev
//     server serving the frontend on :1420, a `tauri build --debug` binary
//     carries its own assets
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture config sets language zh-TW)
// Usage: node scripts/e2e-settings-general.mjs [screenshotOut]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, sleep, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

const fixture = createFixtureDir("settings-general");
const modelsDir = join(fixture, "models");
const outputsDir = join(fixture, "outputs");
const extraModelsDir = join(fixture, "models-extra");
const newOutputDir = join(fixture, "outputs-alt");
const cfg = writeFixtureConfig(fixture, {
  modelDirs: [modelsDir],
  outputDir: outputsDir,
  filenameTemplate: "{date}/{seq:5d}_{seed}",
  civitaiEnabled: true,
  saveIntermediateImages: false,
  flashAttn: true,
  port: 17860,
  extraArgs: [],
});
const shotOut = process.argv[2] ?? artifactPath("e2e-settings-general.png");

const readConfig = () => JSON.parse(readFileSync(join(fixture, "sngtoo.json"), "utf8"));
const app = await launchApp({ label: "settings-general", cwd: fixture, cleanupDir: fixture });

try {
  await waitForAppReady(app);

  const settingsClosed = `return !([...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '設定'));`;
  const dialogText = () =>
    app.exec(`(() => {
      const d = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].pop();
      return d ? { title: d.querySelector('h2,h3')?.textContent?.trim() ?? '', text: d.innerText } : null;
    })()`);
  const switchState = (aria) =>
    app.exec(`(() => {
      const el = [...document.querySelectorAll('button[role=switch]')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(aria)});
      return el ? el.getAttribute('aria-checked') === 'true' : null;
    })()`);
  const fieldValue = ({ aria = null, id = null }) =>
    app.exec(`(() => {
      const el = ${aria
        ? `[...document.querySelectorAll('input,textarea,select')].find(e => e.getAttribute('aria-label') === ${JSON.stringify(aria)})`
        : `document.getElementById(${JSON.stringify(id)})`};
      return el ? el.value : null;
    })()`);
  const closeSettings = async () => {
    await app.clickDialogButton("取消");
    await app.poll("settings closed", settingsClosed, 5000);
  };

  // 1. General tab reflects fixture config values.
  await app.openSettings("一般");
  const initialText = (await dialogText())?.text ?? "";
  app.check(
    "Settings opens on General with appearance, startup, Civitai and output sections",
    initialText.includes("外觀") && initialText.includes("啟動") && initialText.includes("Civitai") && initialText.includes("輸出"),
    JSON.stringify(initialText.slice(0, 120)),
  );
  const initialGeneral = {
    language: await fieldValue({ id: "settings-language" }),
    uiScale: await fieldValue({ id: "settings-ui-scale" }),
    outputDir: await fieldValue({ id: "settings-output-dir" }),
    filenameTemplate: await fieldValue({ id: "settings-filename-tpl" }),
    restore: await switchState("開啟程式時還原上次的工作"),
    civitai: await switchState("從 Civitai 取得 LoRA 資訊與預覽圖"),
    saveIntermediate: await switchState("保留中間圖"),
  };
  app.check(
    "General fields show fixture config values",
    initialGeneral.language === "zh-TW" &&
      initialGeneral.uiScale === "1" &&
      initialGeneral.outputDir === outputsDir &&
      initialGeneral.filenameTemplate === "{date}/{seq:5d}_{seed}" &&
      initialGeneral.restore === false &&
      initialGeneral.civitai === true &&
      initialGeneral.saveIntermediate === false,
    JSON.stringify(initialGeneral),
  );

  // 2. Edit General: output folder, template via token chip, two switches.
  await app.setControl({ selector: "#settings-output-dir", value: newOutputDir });
  await app.setControl({ selector: "#settings-filename-tpl", value: "{year}" });
  for (const token of ["{seq:5d}", "{seed}"]) {
    const clicked = await app.exec(`(() => {
      const b = [...document.querySelectorAll('[role=dialog] button')].find(x => x.textContent.trim() === ${JSON.stringify(token)});
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    app.check(`template token ${token} button is clickable`, clicked === true);
  }
  await app.poll("template token appended", `return document.querySelector('#settings-filename-tpl')?.value === '{year}_{seq:5d}_{seed}';`, 3000);
  await app.clickByAria("從 Civitai 取得 LoRA 資訊與預覽圖");
  await app.clickByAria("保留中間圖");
  const edited = {
    filename: await fieldValue({ id: "settings-filename-tpl" }),
    civitai: await switchState("從 Civitai 取得 LoRA 資訊與預覽圖"),
    saveIntermediate: await switchState("保留中間圖"),
  };
  app.check(
    "General edits update controls before save",
    edited.filename === "{year}_{seq:5d}_{seed}" && edited.civitai === false && edited.saveIntermediate === true,
    JSON.stringify(edited),
  );
  await app.clickDialogButton("儲存");
  await app.poll("settings closed after general save", settingsClosed, 10000);
  const savedGeneral = readConfig();
  app.check(
    "General settings are persisted to sngtoo.json",
    savedGeneral.outputDir === newOutputDir &&
      savedGeneral.filenameTemplate === "{year}_{seq:5d}_{seed}" &&
      savedGeneral.civitaiEnabled === false &&
      savedGeneral.saveIntermediateImages === true &&
      savedGeneral.restoreSessionOnLaunch === false,
    JSON.stringify({
      outputDir: savedGeneral.outputDir,
      template: savedGeneral.filenameTemplate,
      civitai: savedGeneral.civitaiEnabled,
      intermediate: savedGeneral.saveIntermediateImages,
    }),
  );

  // 3. Paths tab reflects fixture paths, model dirs and optional asset sections.
  await app.openSettings("路徑");
  await app.poll("TAESD folder listed on Paths", `return document.querySelector('[role=dialog]')?.innerText.includes('vae_approx');`, 15000);
  const paths = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    if (!dlg) return null;
    const val = (id) => dlg.querySelector('#' + id)?.value ?? null;
    return {
      text: dlg.innerText,
      upscalerDir: val('settings-upscalerDir'),
      embdDir: val('settings-embdDir'),
      engineDir: val('settings-engineDir'),
      addModelInputAria: [...dlg.querySelectorAll('input')].find(i => (i.getAttribute('aria-label') ?? '').startsWith('模型資料夾'))?.getAttribute('aria-label') ?? null,
      downloadButtons: [...dlg.querySelectorAll('button')].filter(b => b.textContent.trim() === '下載').length,
    };
  })()`);
  app.check(
    "Paths tab shows configured engine/upscaler/embedding/model folders",
    paths &&
      paths.upscalerDir === cfg.upscalerDir &&
      paths.embdDir === cfg.embdDir &&
      paths.engineDir === cfg.engineDir &&
      paths.text.includes(modelsDir) &&
      paths.addModelInputAria !== null,
    JSON.stringify({ ...paths, text: undefined }),
  );
  app.check(
    "Paths tab shows ONNX preprocessor, detailer and TAESD asset guidance",
    !!paths?.text.includes("ONNX 前處理器") &&
      paths.text.includes("Detailer 模型") &&
      paths.text.includes("TAESD 預覽模型") &&
      paths.text.includes("rmbg.onnx") &&
      paths.text.includes("taew2_1.safetensors") &&
      paths.text.includes("Anima / Qwen Image 專用 TAESD · Wan 2.1") &&
      paths.downloadButtons >= 1,
    JSON.stringify({ downloadButtons: paths?.downloadButtons }),
  );

  // Add a model directory, save → restart confirmation dialog.
  await app.setControl({ ariaLabel: paths.addModelInputAria, value: extraModelsDir });
  const typedModelDir = await app.exec(`return [...document.querySelectorAll('[role=dialog] input')].find(i => (i.getAttribute('aria-label') ?? '').startsWith('模型資料夾'))?.value ?? null;`);
  app.check("model directory input receives typed value", typedModelDir === extraModelsDir, JSON.stringify({ typedModelDir, extraModelsDir }));
  const added = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    const buttons = dlg ? [...dlg.querySelectorAll('button')].map(x => x.textContent.trim()) : [];
    const b = dlg && [...dlg.querySelectorAll('button')].find(x => x.textContent.trim() === '新增');
    if (!b || b.disabled) return { ok: false, buttons };
    b.click();
    return { ok: true, valueAfter: [...dlg.querySelectorAll('input')].find(i => (i.getAttribute('aria-label') ?? '').startsWith('模型資料夾'))?.value ?? null };
  })()`);
  app.check("Paths add-model button adds the directory row", added?.ok === true, JSON.stringify(added));
  await app.poll("new model dir listed", `return document.querySelector('[role=dialog]')?.innerText.includes(${JSON.stringify(extraModelsDir)});`, 5000);
  await app.clickDialogButton("儲存");
  const restart = await app.poll(
    "restart engine confirmation",
    `(() => { const d = document.querySelector('[role=alertdialog]'); return d ? { title: d.querySelector('h3')?.textContent?.trim() ?? '', text: d.innerText } : null; })()`,
    5000,
  );
  app.check(
    "Saving changed model directories asks to restart the engine",
    restart.title === "要重啟引擎嗎？" && restart.text.includes("需要重啟引擎才會生效"),
    JSON.stringify(restart.title),
  );
  await app.clickDialogButton("稍後重啟");
  await app.poll("settings closed after paths save", settingsClosed, 10000);
  const savedPaths = readConfig();
  app.check(
    "Added model directory is persisted",
    JSON.stringify(savedPaths.modelDirs) === JSON.stringify([modelsDir, extraModelsDir]),
    JSON.stringify(savedPaths.modelDirs),
  );

  // 4. Engine tab shows current toggles/port/extra flags; change them and save.
  await app.openSettings("引擎");
  const engineBefore = {
    text: (await dialogText())?.text ?? "",
    flashAttn: await switchState("Flash Attention"),
    offloadCpu: await switchState("權重卸載至 CPU"),
    vaeCpu: await switchState("VAE 放於 CPU"),
    port: await fieldValue({ aria: "引擎連接埠" }),
    extraCli: await fieldValue({ id: "settings-extra-cli" }),
  };
  app.check(
    "Engine tab reflects fixture performance toggles, port and extra flags",
    engineBefore.text.includes("效能") &&
      engineBefore.text.includes("進階") &&
      engineBefore.flashAttn === true &&
      engineBefore.offloadCpu === false &&
      engineBefore.vaeCpu === false &&
      engineBefore.port === "17860" &&
      engineBefore.extraCli === "",
    JSON.stringify({ text: engineBefore.text.slice(0, 160), flashAttn: engineBefore.flashAttn, offloadCpu: engineBefore.offloadCpu, vaeCpu: engineBefore.vaeCpu, port: engineBefore.port, extraCli: engineBefore.extraCli }),
  );
  await app.clickByAria("Flash Attention");
  await app.setControl({ ariaLabel: "引擎連接埠", value: "17869" });
  await app.setControl({ selector: "#settings-extra-cli", value: "--verbose --threads 6" });
  await app.clickDialogButton("儲存");
  await app.poll("restart engine confirmation for engine tab", `return !!document.querySelector('[role=alertdialog]');`, 5000);
  await app.clickDialogButton("稍後重啟");
  await app.poll("settings closed after engine save", settingsClosed, 10000);
  const savedEngine = readConfig();
  app.check(
    "Engine toggles, port and parsed extra flags are persisted",
    savedEngine.flashAttn === false &&
      savedEngine.port === 17869 &&
      JSON.stringify(savedEngine.extraArgs) === JSON.stringify(["--verbose", "--threads", "6"]),
    JSON.stringify({ flashAttn: savedEngine.flashAttn, port: savedEngine.port, extraArgs: savedEngine.extraArgs }),
  );

  // 5. Reopen Settings and confirm saved values are shown back in every tab.
  const tab = async (label) => {
    const ok = await app.exec(`(() => {
      const b = [...document.querySelectorAll('[role=dialog] nav button')].find(x => x.textContent.trim() === ${JSON.stringify(label)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`settings tab not found: ${label}`);
    await sleep(300);
  };
  await app.openSettings("一般");
  const reopenedGeneral = {
    outputDir: await fieldValue({ id: "settings-output-dir" }),
    filename: await fieldValue({ id: "settings-filename-tpl" }),
    civitai: await switchState("從 Civitai 取得 LoRA 資訊與預覽圖"),
    saveIntermediate: await switchState("保留中間圖"),
  };
  await tab("引擎");
  const reopenedEngine = {
    flashAttn: await switchState("Flash Attention"),
    port: await fieldValue({ aria: "引擎連接埠" }),
    extraCli: await fieldValue({ id: "settings-extra-cli" }),
  };
  await tab("路徑");
  const reopenedPathsText = (await dialogText())?.text ?? "";
  app.check(
    "Reopened Settings reflects persisted General, Engine and Paths state",
    reopenedGeneral.outputDir === newOutputDir &&
      reopenedGeneral.filename === "{year}_{seq:5d}_{seed}" &&
      reopenedGeneral.civitai === false &&
      reopenedGeneral.saveIntermediate === true &&
      reopenedEngine.flashAttn === false &&
      reopenedEngine.port === "17869" &&
      reopenedEngine.extraCli === "--verbose --threads 6" &&
      reopenedPathsText.includes(extraModelsDir),
    JSON.stringify({ reopenedGeneral, reopenedEngine, extraModelsListed: reopenedPathsText.includes(extraModelsDir) }),
  );

  const shotOk = await app.captureScreenshot(shotOut);
  app.check("settings general screenshot captured", shotOk, shotOut);
  await closeSettings().catch(() => {});
} catch (e) {
  app.check("settings general e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
}

finish(app, "settings-general");
