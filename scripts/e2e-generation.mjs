// Live E2E for the main generation flow: txt2img + queued job → completion,
// PNG metadata evidence, img2img from the generated result, and applying the
// generated PNG metadata to a new workspace tab. Driven through the real
// debug app's Tauri MCP bridge (9223).
//
// NOT run in CI: this needs a real engine + model weights + GPU. Uses an
// isolated temp fixture folder whose sngtoo.json points at the real engine
// and model directories (read from the repo's sngtoo.json) but writes
// generated images into the fixture's own outputs/ folder. The fixture has
// its own base-dir placeholder engine/sd-server.exe so the developer's real
// config/output folders are not touched.
//
// Prerequisites:
//   - repo sngtoo.json with a real engineDir containing sd-server.exe and
//     modelDirs containing at least one model
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); vite dev on :1420 for `tauri dev` builds
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture sets zh-TW)
//   - optional env:
//       SNGTOO_E2E_GEN_MODEL  substring of the model label to pick
//       SNGTOO_E2E_GEN_STEPS  sampling steps (default 8)
//       SNGTOO_E2E_GEN_SIZE   square size (default 512)
//       SNGTOO_E2E_GEN_SEED   fixed seed (default 424242)
//       SNGTOO_E2E_GEN_PORT   local engine port (default 17960)
//       SNGTOO_E2E_TIMEOUT_MS overall timeout (default 10 min)
// Usage: node scripts/e2e-generation.mjs [screenshotPrefix]
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, repoRoot, sleep, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

const steps = Number(process.env.SNGTOO_E2E_GEN_STEPS ?? 8);
const size = Number(process.env.SNGTOO_E2E_GEN_SIZE ?? 512);
const seed = Number(process.env.SNGTOO_E2E_GEN_SEED ?? 424242);
const prompt1 = "1girl, solo, simple background, blue sky, cel shading";
const prompt2 = "1girl, solo, simple background, sunset beach, warm light";
const prompt3 = "watercolor style, soft colors, 1girl, solo, garden";
const fixture = createFixtureDir("generation");
const shotBase = process.argv[2] ?? artifactPath("e2e-generation").replace(/\.png$/i, "");

// Pull real engine/model paths from the developer's repo config without
// writing anything there; outputs and config stay inside the temp fixture.
const realCfg = JSON.parse(readFileSync(join(repoRoot, "sngtoo.json"), "utf8"));
if (!realCfg.engineDir || !existsSync(join(realCfg.engineDir, "sd-server.exe"))) {
  console.error(`FAIL prerequisites: repo sngtoo.json engineDir has no sd-server.exe (${realCfg.engineDir ?? "unset"})`);
  process.exit(1);
}
const realModelDirs = (realCfg.modelDirs ?? []).filter((d) => d && existsSync(d));
if (!realModelDirs.length) {
  console.error("FAIL prerequisites: repo sngtoo.json has no existing modelDirs");
  process.exit(1);
}
const enginePort = Number(process.env.SNGTOO_E2E_GEN_PORT ?? 17960);
const cfg = writeFixtureConfig(fixture, {
  engineDir: realCfg.engineDir,
  modelDirs: realModelDirs,
  upscalerDir: realCfg.upscalerDir ?? "",
  embdDir: realCfg.embdDir ?? "",
  outputDir: join(fixture, "outputs"),
  port: enginePort,
  flashAttn: realCfg.flashAttn ?? true,
  vaeTiling: realCfg.vaeTiling ?? false,
  offloadToCpu: realCfg.offloadToCpu ?? false,
  vaeOnCpu: realCfg.vaeOnCpu ?? false,
  clipOnCpu: realCfg.clipOnCpu ?? false,
  extraArgs: realCfg.extraArgs ?? [],
  previewMode: "none",
  civitaiEnabled: false,
  mcpEnabled: false,
});
void cfg;

const app = await launchApp({
  label: "generation",
  cwd: fixture,
  cleanupDir: fixture,
  timeoutMs: Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 10 * 60 * 1000),
});

const invoke = async (cmd, args = {}, timeout = 30000) => {
  await app.exec(`window.__e2eInvoke = undefined;
    window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})
      .then(v => { window.__e2eInvoke = { ok: v }; })
      .catch(e => { window.__e2eInvoke = { err: String(e) }; });
    return true;`);
  const res = await app.poll(`invoke ${cmd}`, `return window.__e2eInvoke ?? null;`, timeout);
  if (res.err) throw new Error(`${cmd}: ${res.err}`);
  return res.ok;
};
const clickTabButton = async (text) => {
  const ok = await app.exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled);
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!ok) throw new Error(`tab/button not found or disabled: ${text}`);
  await sleep(150);
};
const clickMenuByText = async (text, { startsWith = true } = {}) => {
  const ok = await app.exec(`(() => {
    const b = [...document.querySelectorAll('[role=menuitem]')].find(x => ${startsWith ? `x.textContent.trim().startsWith(${JSON.stringify(text)})` : `x.textContent.trim().includes(${JSON.stringify(text)})`});
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  if (!ok) throw new Error(`menu item not found: ${text}`);
};

try {
  await waitForAppReady(app);

  // 1. Engine ready + catalog loaded.
  let status = null;
  for (let i = 0; i < 120; i++) {
    status = await invoke("get_server_status");
    if (status?.state === "ready") break;
    if (status?.state === "error") throw new Error(`engine failed to start: ${status.error ?? "unknown error"} (${status.enginePath ?? ""})`);
    await sleep(1000);
  }
  app.check("engine reaches ready state", status?.state === "ready", JSON.stringify({ state: status?.state, port: status?.port, path: status?.enginePath }));
  const modelSelectScript = `(() => {
    const s = [...document.querySelectorAll('select')].find(x => (x.getAttribute('aria-label') ?? '').startsWith('模型資料夾'));
    if (!s) return null;
    const options = [...s.options].filter(o => o.value).map(o => ({ value: o.value, label: o.textContent.trim() }));
    return options.length ? { value: s.value, options } : null;
  })()`;
  const modelInfo = await app.poll("catalog models loaded", modelSelectScript, 120000);
  const wanted = (process.env.SNGTOO_E2E_GEN_MODEL ?? "").toLowerCase();
  const chosen = (wanted && modelInfo.options.find((o) => `${o.label} ${o.value}`.toLowerCase().includes(wanted)))
    || modelInfo.options.find((o) => /anima/i.test(o.label))
    || modelInfo.options[0];
  if (!chosen) throw new Error("no generation models found in the engine catalog");
  if (modelInfo.value !== chosen.value) {
    await app.setControl({
      selector: `select[aria-label=${JSON.stringify("模型資料夾 — 唯讀相容 ComfyUI 目錄結構")}]`,
      value: chosen.value,
    });
  }
  await app.poll("chosen model selected", `(() => {
    const s = [...document.querySelectorAll('select')].find(x => (x.getAttribute('aria-label') ?? '').startsWith('模型資料夾'));
    return s && s.value === ${JSON.stringify(chosen.value)};
  })()`, 15000);
  app.check("catalog offers models and a model is selected", true, JSON.stringify({ chosen: chosen.label, count: modelInfo.options.length }));

  // 2. txt2img setup: Prompt tab text, Params size/steps/seed/batch.
  await clickTabButton("提示詞");
  await app.poll("prompt textarea ready", `return !!document.querySelector('textarea[aria-label="提示詞"]');`, 10000);
  await app.setControl({ ariaLabel: "提示詞", value: prompt1 });
  await app.poll("prompt value set", `return document.querySelector('textarea[aria-label="提示詞"]')?.value === ${JSON.stringify(prompt1)};`, 5000);
  await clickTabButton("參數");
  await app.poll("params inputs ready", `return !!document.querySelector('input[aria-label="W"]') && !!document.querySelector('select[aria-label="即時預覽"]');`, 10000);
  await app.setControl({ ariaLabel: "W", value: String(size) });
  await app.setControl({ ariaLabel: "H", value: String(size) });
  await app.setControl({ ariaLabel: "步數", value: String(steps) });
  await app.setControl({ ariaLabel: "種子碼（-1 為隨機）", value: String(seed) });
  await app.setControl({ ariaLabel: "張數", value: "1" });
  await app.poll(
    "params values applied",
    `(() => {
      const v = (a) => document.querySelector('[aria-label="' + a + '"]')?.value;
      return v('W') === '${size}' && v('H') === '${size}' && v('步數') === '${steps}' && v('種子碼（-1 為隨機）') === '${seed}' && v('張數') === '1';
    })()`,
    5000,
  );
  app.check("txt2img prompt, size, steps, seed and batch are set in the UI", true, JSON.stringify({ size, steps, seed, model: chosen.label }));

  const beforeGallery = await invoke("list_gallery");
  const beforePaths = new Set((beforeGallery ?? []).map((g) => g.filePath));
  app.check("gallery baseline read before generation", Array.isArray(beforeGallery), JSON.stringify({ count: beforeGallery?.length ?? null }));

  // 3. Generate first job, then add a second prompt to the queue while busy.
  await clickTabButton("開始算圖");
  await app.poll("job running (Add to Queue button visible)", `return [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '加入佇列');`, 30000);
  await clickTabButton("提示詞");
  await app.poll("prompt tab during generation", `return !!document.querySelector('textarea[aria-label="提示詞"]');`, 5000);
  await app.setControl({ ariaLabel: "提示詞", value: prompt2 });
  await app.poll("queued prompt value set", `return document.querySelector('textarea[aria-label="提示詞"]')?.value === ${JSON.stringify(prompt2)};`, 5000);
  const queuedClick = await app.exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '加入佇列');
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  app.check("second generation added to the queue while first is running", queuedClick === true);
  const queueShown = await app.poll(
    "queued job indicator",
    `(() => document.body.innerText.includes('排程佇列 (1)') || document.body.innerText.includes('排程佇列(1)'))()`,
    8000,
  );
  app.check("queue count shows 1 pending job", queueShown === true);

  // 4. Wait until both queued txt2img jobs complete.
  const txtDone = await app.poll(
    "two txt2img jobs complete",
    async () => {
      const items = await invoke("list_gallery");
      const fresh = (items ?? []).filter((g) => !beforePaths.has(g.filePath));
      const busy = await app.exec(`return [...document.querySelectorAll('button')].some(b => ['加入佇列', '取消'].includes(b.textContent.trim()) && (b.textContent.trim() === '加入佇列' || b.querySelector('svg')));`);
      return fresh.length >= 2 && !busy ? fresh : null;
    },
    8 * 60 * 1000,
  );
  const newTxt = (txtDone ?? []).slice(0, 2);
  const txtMetas = newTxt.map((g) => g.meta ?? {});
  app.check("two new txt2img images were saved with finished status", newTxt.length === 2, JSON.stringify(newTxt.map((g) => ({ file: g.fileName, meta: !!g.meta }))));
  const promptsSeen = new Set(txtMetas.map((m) => m.prompt));
  app.check("queued prompts both produced results with their own metadata", promptsSeen.has(prompt1) && promptsSeen.has(prompt2), JSON.stringify([...promptsSeen]));
  app.check(
    "txt2img PNG metadata records size, steps, seed, batch and model",
    txtMetas.every((m) => m.width === size && m.height === size && m.steps === steps && m.seed === seed && m.batchCount === 1 && Math.abs((m.cfgScale ?? 0) - (m.cfgScale ?? -1)) < 1e-6 && typeof m.samplingMethod === "string" && m.modelLabel === chosen.label),
    JSON.stringify(txtMetas.map((m) => ({ prompt: m.prompt, w: m.width, h: m.height, steps: m.steps, seed: m.seed, model: m.modelLabel, sampler: m.samplingMethod }))),
  );
  app.check(
    "txt2img result files exist on disk as non-trivial PNGs inside the fixture output folder",
    newTxt.every((g) => g.filePath.startsWith(join(fixture, "outputs")) && existsSync(g.filePath) && statSync(g.filePath).size > 5000 && readFileSync(g.filePath).subarray(0, 4).toString("hex") === "89504e47"),
    JSON.stringify(newTxt.map((g) => ({ file: g.fileName, bytes: existsSync(g.filePath) ? statSync(g.filePath).size : 0 }))),
  );
  const txt2MetaBar = await app.poll(
    "txt2img result + metadata bar visible",
    `(() => {
      const t = document.body.innerText;
      return t.includes('${size}×${size}') && t.includes('${steps}st') && t.includes('seed ${seed}') ? t.slice(0, 400) : null;
    })()`,
    15000,
  );
  app.check("finished txt2img result shows model/size/steps/seed metadata bar", txt2MetaBar != null, JSON.stringify(txt2MetaBar?.slice(0, 220)));
  const txtShot = `${shotBase}-txt2img.png`;
  app.check("txt2img screenshot captured", await app.captureScreenshot(txtShot), txtShot);

  // 5. Img2img: send the latest generated result to Img2Img, edit prompt, generate.
  const sentToImg2Img = await app.exec(`(() => {
    const img = document.querySelector('img.cursor-zoom-in');
    if (!img) return false;
    const r = img.getBoundingClientRect();
    img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    return true;
  })()`);
  app.check("result image context menu opened", sentToImg2Img === true);
  await app.poll("gallery context menu ready", `return [...document.querySelectorAll('[role=menuitem]')].some(x => x.textContent.trim().startsWith('以圖生圖'));`, 5000);
  await clickMenuByText("以圖生圖");
  await app.poll("img2img mode active with draft image", `(() => {
    const hasGenerate = [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '依草稿開始算圖');
    const draft = [...document.querySelectorAll('img')].some(i => (i.alt ?? '') === '圖片草稿' || (i.src ?? '').startsWith('data:image/'));
    return hasGenerate && draft;
  })()`, 15000);
  app.check("Send to Img2Img loads the generated image as the draft init image", true);
  await app.poll("prompt editor in img2img", `return !!document.querySelector('textarea[aria-label="提示詞"]');`, 8000);
  await app.setControl({ ariaLabel: "提示詞", value: prompt3 });
  await app.poll("img2img prompt value set", `return document.querySelector('textarea[aria-label="提示詞"]')?.value === ${JSON.stringify(prompt3)};`, 5000);
  const beforeImg2Img = await invoke("list_gallery");
  const beforeImg2ImgPaths = new Set((beforeImg2Img ?? []).map((g) => g.filePath));
  const img2imgClicked = await app.exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '依草稿開始算圖');
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  app.check("img2img generate button clicked", img2imgClicked === true);
  const img2Done = await app.poll(
    "img2img job completes",
    async () => {
      const items = await invoke("list_gallery");
      const fresh = (items ?? []).filter((g) => !beforeImg2ImgPaths.has(g.filePath));
      const busy = await app.exec(`return document.body.innerText.includes('加入佇列') || [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '取消' && b.querySelector('svg'));`);
      return fresh.length >= 1 && !busy ? fresh : null;
    },
    6 * 60 * 1000,
  );
  const img2Item = img2Done[0];
  const img2Meta = img2Item.meta ?? {};
  app.check(
    "img2img produces a result with its prompt, size, steps, seed and strength metadata",
    img2Meta.prompt === prompt3 && img2Meta.width === size && img2Meta.height === size && img2Meta.steps === steps && img2Meta.seed === seed && typeof img2Meta.strength === "number" && img2Meta.strength > 0,
    JSON.stringify({ file: img2Item.fileName, prompt: img2Meta.prompt, w: img2Meta.width, h: img2Meta.height, steps: img2Meta.steps, seed: img2Meta.seed, strength: img2Meta.strength, model: img2Meta.modelLabel }),
  );
  app.check(
    "img2img result PNG exists on disk with metadata-size file",
    img2Item.filePath.startsWith(join(fixture, "outputs")) && existsSync(img2Item.filePath) && statSync(img2Item.filePath).size > 5000,
    JSON.stringify({ file: img2Item.fileName, bytes: existsSync(img2Item.filePath) ? statSync(img2Item.filePath).size : 0 }),
  );
  const img2Ui = await app.poll(
    "img2img result badge visible",
    `(() => document.body.innerText.includes('以圖生圖 0.65') || document.body.innerText.includes('以圖生圖 0.6') ? true : null)()`,
    10000,
  );
  app.check("img2img summary badge shows draft-init strength", img2Ui === true);
  const img2Shot = `${shotBase}-img2img.png`;
  app.check("img2img screenshot captured", await app.captureScreenshot(img2Shot), img2Shot);

  // 6. Apply generated PNG metadata: Open in new file restores prompt/params.
  await clickTabButton("文生圖");
  await app.poll("txt2img preview image visible", `return !!document.querySelector('img.cursor-zoom-in');`, 8000);
  const metaMenu = await app.exec(`(() => {
    const img = document.querySelector('img.cursor-zoom-in');
    if (!img) return false;
    const r = img.getBoundingClientRect();
    img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    return true;
  })()`);
  app.check("result image context menu opened for metadata apply", metaMenu === true);
  await app.poll("open-in-new-file menu item", `return [...document.querySelectorAll('[role=menuitem]')].some(x => x.textContent.trim().startsWith('在新檔案開啟'));`, 5000);
  const tabsBefore = await app.exec(`return document.querySelectorAll('[role=tab]').length;`);
  await clickMenuByText("在新檔案開啟");
  await app.poll("new metadata tab active", `return document.querySelectorAll('[role=tab]').length === ${tabsBefore + 1} && !!document.querySelector('[role=tab][aria-selected=true]');`, 10000);
  await app.poll("metadata tab prompt restored", `return document.querySelector('textarea[aria-label="提示詞"]')?.value === ${JSON.stringify(prompt3)};`, 10000);
  await clickTabButton("參數");
  await app.poll(
    "metadata tab params restored",
    `(() => {
      const v = (a) => document.querySelector('[aria-label="' + a + '"]')?.value;
      return v('W') === '${size}' && v('H') === '${size}' && v('步數') === '${steps}' && v('種子碼（-1 為隨機）') === '${seed}';
    })()`,
    10000,
  );
  app.check("PNG metadata apply creates a new tab with restored prompt, size, steps and seed", true, JSON.stringify({ prompt: prompt3, size, steps, seed }));
  const metaShot = `${shotBase}-metadata.png`;
  app.check("metadata-applied tab screenshot captured", await app.captureScreenshot(metaShot), metaShot);
} catch (e) {
  app.check("generation e2e completed without exception", false, String(e?.message ?? e).slice(0, 700));
}

finish(app, "generation");
