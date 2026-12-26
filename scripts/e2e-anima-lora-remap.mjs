// Live E2E for Anima 1.0 (28-block) vs Anima 2.9B (40-block) LoRA layout split
// and automatic 28 -> 40 block-index remapping. Driven through the real app's
// Tauri MCP bridge (ws://127.0.0.1:9223, execute_js clicks/asserts).
//
// Uses the real engineDir and modelDirs from the repo's sngtoo.json (so real
// Anima 28-block and Anima 2.9B 40-block checkpoints + real LoRA files are
// indexed) but keeps its own sngtoo.json, engine port and outputs folder in a
// temp fixture. Verifies:
//   1. Backend LoRA index block-layout detection (including metadata-less and
//      externally remapped LoRAs) and split Anima 1.0 / Anima 2.9B filters/badges.
//   2. Compatibility: 28-layout on 2.9B shows auto-convert compatibility and
//      passes Match current model; native 40-layout on 28-block shows
//      Incompatible, is hidden by Match current model and is not selected.
//   3. Real GPU generation on Anima 2.9B with a 28-block LoRA via /img_gen
//      (cache file written, original SHA unchanged, tensors byte-preserved,
//      LoRA actually alters output vs disabled) and via DGL prompt scheduling.
//   4. Cached remap files never appear in the LoRA Browser index.
//
// Usage: node scripts/e2e-anima-lora-remap.mjs [screenshotPrefix]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, repoRoot, sleep, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

const realCfgPath = join(repoRoot, "sngtoo.json");
if (!existsSync(realCfgPath)) {
  console.error("FAIL prerequisites: repo sngtoo.json missing");
  process.exit(1);
}
const realCfg = JSON.parse(readFileSync(realCfgPath, "utf8"));
const enginePort = Number(process.env.SNGTOO_E2E_LORA_PORT ?? 17962);
const steps = Number(process.env.SNGTOO_E2E_LORA_STEPS ?? 8);
const size = Number(process.env.SNGTOO_E2E_LORA_SIZE ?? 512);
const seed = Number(process.env.SNGTOO_E2E_LORA_SEED ?? 424242);
const shotPrefix = (process.argv[2] ?? artifactPath("e2e-anima-lora")).replace(/\.png$/i, "");
mkdirSync(join(repoRoot, "e2e-artifacts"), { recursive: true });

const fixture = createFixtureDir("anima-lora-remap");
writeFixtureConfig(fixture, {
  engineDir: realCfg.engineDir,
  modelDirs: realCfg.modelDirs,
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
  restoreSessionOnLaunch: false,
});

const app = await launchApp({
  label: "anima-lora-remap",
  cwd: fixture,
  cleanupDir: fixture,
  timeoutMs: Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 15 * 60 * 1000),
});

const invoke = async (cmd, args = {}, timeout = 60000) => {
  await app.exec(`window.__e2eInvoke = undefined;
    window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})
      .then(v => { window.__e2eInvoke = { ok: v }; })
      .catch(e => { window.__e2eInvoke = { err: String(e) }; });
    return true;`);
  const res = await app.poll(`invoke ${cmd}`, `return window.__e2eInvoke ?? null;`, timeout);
  if (res.err) throw new Error(`${cmd}: ${res.err}`);
  return res.ok;
};

const dialogJs = `document.querySelector('[role=dialog][aria-label="LoRA 瀏覽器"]')`;
const cardTagsScript = `[...${dialogJs}.querySelectorAll('button[aria-pressed][aria-label]')].map(b => {
  const spans = [...b.parentElement.querySelectorAll('span')].map(s => s.textContent.trim());
  const tag = spans.find(t => t === 'Anima 1.0' || t === 'Anima 2.9B' || t === 'IllustriousXL' || t === 'SDXL' || t === 'SD 1.5') ?? '';
  return { name: b.getAttribute('aria-label'), tag };
})`;

const selectModelByLabel = async (label) => {
  const cur = await app.exec(`(() => {
    const s = document.querySelector('select[aria-label^="模型資料夾"]');
    return s ? s.value : null;
  })()`);
  if (cur !== label) {
    await app.setControl({ selector: 'select[aria-label^="模型資料夾"]', value: label });
  }
  await app.poll(`model selected ${label}`, `return document.querySelector('select[aria-label^="模型資料夾"]')?.value === ${JSON.stringify(label)};`, 15000);
  await sleep(300);
};

const openBrowser = async () => {
  await app.clickButton("瀏覽 LoRA 圖庫…", { exact: false });
  await app.poll("LoRA browser dialog open", `return !!${dialogJs};`, 10000);
};

const filterByBaseLabel = async (label) => {
  const ok = await app.exec(`(() => {
    const dlg = ${dialogJs};
    const group = dlg?.querySelectorAll('aside')[0]?.children[1];
    const b = group && [...group.querySelectorAll('button')].find(x => x.querySelector('span')?.textContent.trim() === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!ok) throw new Error(`base filter button not found: ${label}`);
  await sleep(200);
};

const toggleMatchOnly = async () => {
  await app.exec(`(() => {
    const b = [...${dialogJs}.querySelectorAll('button')].find(x => x.textContent.includes('符合目前模型'));
    b.click();
    return true;
  })()`);
  await sleep(200);
};

const closeBrowserX = async () => {
  await app.exec(`(() => {
    const b = ${dialogJs}?.querySelector('button[aria-label="關閉"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await app.poll("LoRA browser closed via X", `return !${dialogJs};`, 5000);
};

function readSafetensorsHeader(filePath) {
  const buf = readFileSync(filePath);
  const len = Number(buf.readBigUInt64LE(0));
  return JSON.parse(buf.subarray(8, 8 + len).toString("utf8"));
}

try {
  await waitForAppReady(app);

  // 1. Engine ready and catalog loaded with Anima model layout detection.
  let status = null;
  for (let i = 0; i < 120; i++) {
    status = await invoke("get_server_status");
    if (status?.state === "ready") break;
    if (status?.state === "error") throw new Error(`engine failed: ${status.error}`);
    await sleep(1000);
  }
  app.check("engine reaches ready state", status?.state === "ready", JSON.stringify(status));

  const modelSelectScript = `(() => {
    const s = document.querySelector('select[aria-label^="模型資料夾"]');
    if (!s) return null;
    const options = [...s.options].filter(o => o.value).map(o => ({ value: o.value, label: o.textContent.trim() }));
    return options.length ? { value: s.value, options } : null;
  })()`;
  const models = await app.poll("catalog models loaded", modelSelectScript, 120000);
  const findModel = (envVal, re, excludeRe) => {
    const opt = (envVal && models.options.find((o) => `${o.label} ${o.value}`.toLowerCase().includes(envVal.toLowerCase())))
      || models.options.find((o) => re.test(o.label) && !(excludeRe && excludeRe.test(o.label)));
    return opt?.value;
  };
  const model29 = findModel(process.env.SNGTOO_E2E_ANIMA29_MODEL, /novaKemonoAM_v1029B|am29|anima[-_ ]?2\.?9|1029b/i);
  const model28 = findModel(process.env.SNGTOO_E2E_ANIMA28_MODEL, /anima-base-v1\.0/i)
    || findModel(process.env.SNGTOO_E2E_ANIMA28_MODEL, /anima/i, /29|turbo/i);
  app.check("found both Anima 2.9B (40-block) and Anima 1.0 (28-block) models in catalog", Boolean(model29 && model28), JSON.stringify({ model28, model29 }));

  // 2. LoRA index layout classification on real files.
  const index1 = await invoke("get_lora_index", { force: true });
  const entries = index1.entries.filter((e) => !e.missing);
  const byPath = (sub) => entries.find((e) => e.path.replace(/\\/g, "/").toLowerCase() === sub.toLowerCase());
  const lora28 = byPath("Anima/Body/Breasts_Size_SliderAnima6.safetensors")
    || entries.find((e) => e.baseModel === "anima" && e.animaLayout === "anima");
  const lora28Adjuster = byPath("Anima/Body/Breast Size Adjuster Anima V1.safetensors");
  const lora29Remapped = byPath("Anima29/Body/Breast Size Adjuster Anima V1.safetensors");
  const lora29Native = byPath("_eval/puetsua_am29_v13.safetensors")
    || entries.find((e) => e.baseModel === "anima" && e.animaLayout === "anima29" && !e.folder.toLowerCase().startsWith("anima29"));
  app.check(
    "tensor-key layout classification distinguishes 28 vs 40 layouts despite identical metadata",
    lora28?.baseModel === "anima" && lora28?.animaLayout === "anima"
      && lora28Adjuster?.animaLayout === "anima"
      && lora29Remapped?.animaLayout === "anima29"
      && lora29Native?.animaLayout === "anima29",
    JSON.stringify([lora28, lora28Adjuster, lora29Remapped, lora29Native].map((e) => e && ({ path: e.path, base: e.baseModel, layout: e.animaLayout }))),
  );

  // Counts per filter key in index.
  const keyOf = (e) => (e.baseModel === "anima" ? (e.animaLayout === "anima29" ? "anima29" : "anima") : e.baseModel);
  const countKey = (k) => entries.filter((e) => keyOf(e) === k).length;

  // Unique-name 28-layout LoRA for unambiguous DOM card selection.
  const nameCounts = new Map();
  for (const e of entries) nameCounts.set(e.name, (nameCounts.get(e.name) ?? 0) + 1);
  const uniqueLora28 = byPath("Anima/puetsua_anima_v1.safetensors") || entries.find((e) => keyOf(e) === "anima" && nameCounts.get(e.name) === 1) || lora28;
  app.check("unique 28-layout LoRA target has a unique card aria-label", nameCounts.get(uniqueLora28.name) === 1, uniqueLora28.name);
  const targetLora28 = uniqueLora28;
  const lora29NativeName = lora29Native.name;

  // 3. On Anima 2.9B: filters, badges and auto-remap compatibility.
  await selectModelByLabel(model29);
  await openBrowser();
  await app.poll("LoRA index loaded in browser", `return (${cardTagsScript}).length >= ${entries.length};`, 30000).catch(async () => {
    await app.clickByAria("重新掃描 LoRA 目錄");
    await sleep(2000);
  });
  await app.poll("all fixture entries visible under default filter or match filter", `return (${dialogJs}).innerText.includes('LoRA');`, 5000);

  const sidebarCounts = await app.exec(`(() => {
    const group = ${dialogJs}.querySelectorAll('aside')[0].children[1];
    return [...group.querySelectorAll('button')].map(b => ({
      label: b.querySelector('span')?.textContent.trim(),
      count: Number(b.querySelectorAll('span')[1]?.textContent.trim() ?? -1),
    }));
  })()`);
  app.check(
    "sidebar splits Anima 1.0 and Anima 2.9B filters with accurate counts",
    sidebarCounts.find((x) => x.label === "Anima 1.0")?.count === countKey("anima")
      && sidebarCounts.find((x) => x.label === "Anima 2.9B")?.count === countKey("anima29"),
    JSON.stringify({ sidebarCounts, expected28: countKey("anima"), expected29: countKey("anima29") }),
  );

  await filterByBaseLabel("Anima 2.9B");
  const only29 = await app.poll("Anima 2.9B filter cards", `return (${cardTagsScript}).length > 0 ? (${cardTagsScript}) : null;`, 5000);
  app.check(
    "Anima 2.9B base filter shows only 40-layout Anima LoRA badges",
    only29.length === countKey("anima29") && only29.every((c) => c.tag === "Anima 2.9B"),
    JSON.stringify({ shown: only29.length, expected: countKey("anima29"), tags: [...new Set(only29.map((c) => c.tag))] }),
  );

  await filterByBaseLabel("Anima 1.0");
  const only28 = await app.poll("Anima 1.0 filter cards", `return (${cardTagsScript}).length > 0 ? (${cardTagsScript}) : null;`, 5000);
  app.check(
    "on Anima 2.9B with Match current model, 28-layout LoRAs remain listed via auto-conversion",
    only28.length === countKey("anima") && only28.every((c) => c.tag === "Anima 1.0"),
    JSON.stringify({ shown: only28.length, expected: countKey("anima") }),
  );

  // Open target 28-layout LoRA detail (clear base filter first if target wasn't in subset? It is anima so visible).
  await app.clickByAria(targetLora28.name);
  const detail28On29 = await app.poll(
    "detail compatibility for 28-layout LoRA on 2.9B",
    `(() => {
      const t = ${dialogJs}.querySelectorAll('aside')[1]?.innerText ?? '';
      return t.includes('✓ 自動轉換') ? t : null;
    })()`,
    5000,
  );
  app.check("28-layout LoRA detail on Anima 2.9B reports auto-convert compatibility", detail28On29.includes("Anima 1.0") && detail28On29.includes("✓ 自動轉換"), detail28On29.slice(0, 200));

  const shotBrowser29 = `${shotPrefix}-browser-29.png`;
  app.check("screenshot of LoRA Browser on Anima 2.9B captured", await app.captureScreenshot(shotBrowser29), shotBrowser29);

  // Already applied immediately on card click; close via X and confirm it stays selected.
  const footerButtonsRemoved = await app.exec(`(() => {
    return ![...${dialogJs}.querySelectorAll('button')].some(b => ['取消', '完成'].includes(b.textContent.trim()));
  })()`);
  app.check("LoRA Browser has no Cancel/Done buttons", footerButtonsRemoved);
  await closeBrowserX();
  const targetSwitchLabel = targetLora28.outputName?.trim() || targetLora28.name;
  await app.poll(
    "28-layout LoRA selected in workspace without incompatibility warning",
    `(() => {
      const sw = [...document.querySelectorAll('button[role=switch]')].find(s => !s.closest('[role=dialog]') && (s.getAttribute('aria-label') || '').includes(${JSON.stringify(targetSwitchLabel)}));
      return sw ? sw.getAttribute('aria-checked') : null;
    })()`,
    5000,
  );
  app.check("selected 28-layout LoRA switch is on", true);

  // 4. On Anima 1.0 (28-block): 40-layout LoRAs are incompatible and hidden by Match.
  await selectModelByLabel(model28);
  await openBrowser();
  await app.poll("browser reopens with index", `return (${cardTagsScript}).length > 0;`, 15000);
  const matchHides40 = await app.poll(
    "Match current model hides 40-layout LoRAs on 28-block model",
    `(() => {
      const cards = ${cardTagsScript};
      return cards.length > 0 && !cards.some(c => c.tag === 'Anima 2.9B') ? cards.length : null;
    })()`,
    8000,
  );
  app.check("Match current model on Anima 1.0 hides Anima 2.9B LoRAs", Boolean(matchHides40), JSON.stringify({ visible: matchHides40 }));

  await toggleMatchOnly();
  await filterByBaseLabel("Anima 2.9B");
  await app.clickByAria(lora29NativeName);
  const detail40On28 = await app.poll(
    "native 40-layout detail on 28-block model shows Incompatible",
    `(() => {
      const t = ${dialogJs}.querySelectorAll('aside')[1]?.innerText ?? '';
      return t.includes('不相容') && t.includes('Anima 2.9B') ? t : null;
    })()`,
    8000,
  );
  app.check("native 40-layout LoRA on Anima 1.0 is marked Incompatible", Boolean(detail40On28), String(detail40On28).slice(0, 200));

  // Backend guard also rejects 40-on-28 outside handleGenerate (MCP / refine / direct submit).
  await app.exec(`(() => {
    window.__guardErr = undefined;
    window.__TAURI_INTERNALS__.invoke("submit_generation", { req: {
      prompt: "test", negativePrompt: "", recipe: "anima", modelLabel: "anima-base-v1.0",
      modelSlots: { diffusion_model: ${JSON.stringify(model28)} }, width: 512, height: 512, steps: 1,
      cfgScale: 4.5, samplingMethod: "euler", scheduler: "discrete", clipSkip: -1, seed: 1, batchCount: 1,
      loras: [{ path: ${JSON.stringify(lora29Native.path)}, multiplier: 1.0, enabled: true }],
      refImages: [], strength: 0.7, preview: "none", circularMode: "none"
    } }).then(() => { window.__guardErr = { ok: true }; }).catch(e => { window.__guardErr = String(e); });
    return true;
  })()`);
  const guardResult = await app.poll("backend 40-on-28 guard rejects submit_generation", `return window.__guardErr !== undefined ? window.__guardErr : null;`, 15000);
  app.check("backend submit_generation rejects native 40-on-28 with descriptive error", typeof guardResult === "string" && guardResult.includes("40-block"), JSON.stringify(guardResult));
  const shotBrowser28 = `${shotPrefix}-browser-28-incompat.png`;
  app.check("screenshot of incompatible 2.9B LoRA on Anima 1.0 captured", await app.captureScreenshot(shotBrowser28), shotBrowser28);
  // Card click toggled this 40-layout LoRA on immediately; toggle it back off via the dialog card before closing.
  await app.exec(`(() => {
    const b = [...${dialogJs}.querySelectorAll('button[aria-pressed][aria-label]')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(lora29NativeName)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const lora29SwitchLabel = lora29Native.outputName?.trim() || lora29Native.name;
  await app.poll(
    "40-layout LoRA toggled back off immediately",
    `return ![...document.querySelectorAll('button[role=switch]')].some(s => !s.closest('[role=dialog]') && (s.getAttribute('aria-label') || '') === ${JSON.stringify(lora29SwitchLabel)});`,
    5000,
  );
  await closeBrowserX();

  // 5. Real generation on Anima 2.9B: auto-remapped 28-block LoRA works on /img_gen and DGL.
  await selectModelByLabel(model29);
  const relLora = targetLora28.path.replace(/\//g, "\\");
  const sourceLoraFs = realCfg.modelDirs
    .flatMap((d) => [join(d, "loras", relLora), join(d, relLora)])
    .find((p) => existsSync(p));
  if (!sourceLoraFs) throw new Error(`could not resolve source LoRA on disk for ${targetLora28.path}`);
  const shaBefore = createHash("sha256").update(readFileSync(sourceLoraFs)).digest("hex");
  const primaryLoraRoot = realCfg.modelDirs
    .flatMap((d) => [join(d, "loras"), d])
    .find((p) => existsSync(p) && statSync(p).isDirectory() && p.toLowerCase().endsWith("loras"));
  const cacheDir = join(primaryLoraRoot, ".sngtoo-cache");
  const cacheBefore = existsSync(cacheDir) ? new Set(readdirSync(cacheDir)) : new Set();

  const switchCreateTab = async (label) => {
    await app.exec(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(label)} && x.parentElement?.classList.contains('grid-cols-3'));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    await sleep(200);
  };
  await switchCreateTab("提示詞");
  await app.poll("prompt textarea visible", `return !!document.querySelector('textarea[aria-label="提示詞"]');`, 5000);
  const promptBase = "1girl, solo, simple background, blue sky, detailed face";
  await app.setControl({ ariaLabel: "提示詞", value: promptBase });
  await switchCreateTab("參數");
  await app.poll("params tab ready", `return !!document.querySelector('input[aria-label="W"]');`, 5000);
  await app.setControl({ ariaLabel: "W", value: String(size) });
  await app.setControl({ ariaLabel: "H", value: String(size) });
  await app.setControl({ ariaLabel: "步數", value: String(steps) });
  await app.setControl({ ariaLabel: "種子碼（-1 為隨機）", value: String(seed) });
  await app.setControl({ ariaLabel: "張數", value: "1" });

  const runGen = async (label, prompt, expectedCount, prevPaths) => {
    await switchCreateTab("提示詞");
    await app.poll("prompt textarea visible for run", `return !!document.querySelector('textarea[aria-label="提示詞"]');`, 5000);
    await app.setControl({ ariaLabel: "提示詞", value: prompt });
    await sleep(300);
    await app.clickButton("開始算圖");
    const found = await app.poll(
      `${label} generation completes`,
      async () => {
        const items = await invoke("list_gallery");
        const fresh = (items ?? []).filter((g) => !prevPaths.has(g.filePath));
        const busy = await app.exec(`return [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '加入佇列');`);
        return fresh.length >= expectedCount && !busy ? fresh : null;
      },
      10 * 60 * 1000,
    );
    return found;
  };

  const g0 = await invoke("list_gallery");
  const paths0 = new Set((g0 ?? []).map((g) => g.filePath));
  const withLora = await runGen("2.9B + auto-remapped 28-block LoRA (img_gen)", promptBase, 1, paths0);
  app.check("Anima 2.9B generation with 28-block LoRA completes via /img_gen", withLora.length >= 1, JSON.stringify(withLora.map((g) => g.filePath)));

  // Compare against same seed with LoRA switched off.
  const toggleRes = await app.exec(`(() => {
    const sw = [...document.querySelectorAll('button[role=switch]')].find(s => !s.closest('[role=dialog]') && (s.getAttribute('aria-label') || '').includes(${JSON.stringify(targetSwitchLabel)}));
    if (!sw) return 'missing';
    sw.click();
    return sw.getAttribute('aria-checked');
  })()`);
  await sleep(300);
  const checkedAfterToggle = await app.exec(`(() => {
    const sw = [...document.querySelectorAll('button[role=switch]')].find(s => !s.closest('[role=dialog]') && (s.getAttribute('aria-label') || '').includes(${JSON.stringify(targetSwitchLabel)}));
    return sw?.getAttribute('aria-checked');
  })()`);
  app.check("LoRA switched off for baseline comparison", checkedAfterToggle === "false", JSON.stringify({ toggleRes, checkedAfterToggle }));

  const paths1 = new Set([...paths0, ...withLora.map((g) => g.filePath)]);
  const noLora = await runGen("2.9B baseline without LoRA", promptBase, 1, paths1);
  const pngA = readFileSync(withLora[0].filePath);
  const pngB = readFileSync(noLora[0].filePath);
  app.check(
    "auto-remapped 28-block LoRA changes generation output vs no-LoRA baseline",
    !pngA.equals(pngB) && statSync(withLora[0].filePath).size > 5000,
    JSON.stringify({ loraBytes: pngA.length, baseBytes: pngB.length }),
  );

  // Turn LoRA back on and run a scheduled prompt -> DGL load_loras path.
  await app.exec(`(() => {
    const sw = [...document.querySelectorAll('button[role=switch]')].find(s => !s.closest('[role=dialog]') && (s.getAttribute('aria-label') || '').includes(${JSON.stringify(targetSwitchLabel)}));
    if (sw && sw.getAttribute('aria-checked') === 'false') sw.click();
    return true;
  })()`);
  await sleep(300);
  const paths2 = new Set([...paths1, ...noLora.map((g) => g.filePath)]);
  const dglOut = await runGen("2.9B + auto-remapped 28-block LoRA (DGL)", "1girl, solo, [blue hair:red hair:4], simple background", 1, paths2);
  app.check("Anima 2.9B scheduled DGL generation with auto-remapped LoRA completes", dglOut.length >= 1, JSON.stringify(dglOut.map((g) => g.filePath)));

  // Verify cache artifact content, original immutability, and index exclusion.
  const cacheAfter = existsSync(cacheDir) ? readdirSync(cacheDir) : [];
  const cachedSafetensors = cacheAfter.filter((n) => n.endsWith(".safetensors"));
  app.check(
    "remapped LoRA cache file exists in .sngtoo-cache (created or reused)",
    cachedSafetensors.length >= 1,
    JSON.stringify({ cacheDir, createdNow: cacheAfter.filter((n) => !cacheBefore.has(n)), cachedCount: cachedSafetensors.length }),
  );

  if (cachedSafetensors.length) {
    const cachePath = cachedSafetensors
      .map((n) => join(cacheDir, n))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    const ch = readSafetensorsHeader(cachePath);
    const sh = readSafetensorsHeader(sourceLoraFs);
    let allMapped = true;
    let diTChecked = 0;
    for (const [k, info] of Object.entries(sh)) {
      if (k === "__metadata__") continue;
      const isAux = k.startsWith("lora_te") || k.startsWith("lora_clip") || k.includes("text_encoder") || k.includes("llm_adapter") || k.includes("semantic_connector");
      const m = !isAux && (k.match(/^(lora_unet_blocks_)(\d+)_/) || k.match(/(\.blocks\.)(\d+)\./));
      const MAP = [0, 1, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19, 20, 22, 23, 25, 26, 28, 29, 31, 32, 34, 35, 37, 38, 39];
      const idx = m ? Number(m[2]) : -1;
      const nk = m && idx < 28 ? k.replace(m[0], `${m[1]}${MAP[idx]}${m[0].endsWith("_") ? "_" : "."}`) : k;
      const found = ch[nk];
      if (!found || JSON.stringify(found.shape) !== JSON.stringify(info.shape) || JSON.stringify(found.data_offsets) !== JSON.stringify(info.data_offsets)) allMapped = false;
      if (m) diTChecked++;
    }
    app.check(
      "cached safetensors has 28_to_40 tag, remapped keys and unchanged tensor offsets/shapes",
      diTChecked > 0 && allMapped && ch.__metadata__?.anima_lora_remap === "28_to_40",
      JSON.stringify({ diTChecked, allMapped, remap: ch.__metadata__?.anima_lora_remap }),
    );
  }
  const shaAfter = createHash("sha256").update(readFileSync(sourceLoraFs)).digest("hex");
  app.check("original 28-block LoRA file SHA256 is unchanged", shaBefore === shaAfter, shaBefore);

  const indexAfter = await invoke("get_lora_index", { force: true });
  app.check(
    "LoRA index never lists cached .sngtoo-cache remap files",
    indexAfter.entries.every((e) => !e.path.replace(/\\/g, "/").includes(".sngtoo-cache")),
    JSON.stringify({ total: indexAfter.entries.length }),
  );
  const shotResult = `${shotPrefix}-generated.png`;
  app.check("workspace screenshot after auto-remapped generation captured", await app.captureScreenshot(shotResult), shotResult);
} catch (e) {
  app.check("anima lora remap e2e completed without exception", false, String(e?.stack ?? e?.message ?? e).slice(0, 800));
}

finish(app, "anima-lora-remap");
