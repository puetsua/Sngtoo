// E2E verification for #20 WD14 Tagger image prompt interrogation,
// metadata-first guard, tag selection/threshold filtering, prompt apply modes,
// and Settings → Paths WD14 model status, through the Tauri MCP bridge.
//
// Isolated fixture: temp folder with sngtoo.json and two gallery PNGs:
//   - plain_ref.png (no prompt metadata)
//   - sngtoo_meta.png (valid PNG with embedded `sngtoo` iTXt metadata)
// No GPU/network is needed.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); `tauri dev` builds also need vite on :1420
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture config sets language zh-TW)
// Usage: node scripts/e2e-wd14-interrogate.mjs [screenshotOut]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactPath, createFixtureDir, finish, launchApp, sleep, TINY_PNG, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

// Minimal protobuf encoder to build a real ONNX ModelProto accepted by tract-onnx:
// input_1 [1,448,448,3] -> ReduceMean(axes=[1,2,3]) -> Mul(0) -> Add(probs [1,8]) -> output [1,8].
const pbVarint = (n) => {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return Buffer.from(out);
};
const pbTag = (field, wire) => pbVarint((field << 3) | wire);
const pbInt = (field, val) => Buffer.concat([pbTag(field, 0), pbVarint(val)]);
const pbBytes = (field, buf) => Buffer.concat([pbTag(field, 2), pbVarint(buf.length), buf]);
const pbStr = (field, str) => pbBytes(field, Buffer.from(str, "utf8"));
const pbValueInfo = (name, dims) => {
  const shape = Buffer.concat(dims.map((d) => pbBytes(1, pbInt(1, d))));
  const tensorType = Buffer.concat([pbInt(1, 1), pbBytes(2, shape)]);
  return Buffer.concat([pbStr(1, name), pbBytes(2, pbBytes(1, tensorType))]);
};
const pbFloatTensor = (name, dims, floats) => {
  const raw = Buffer.alloc(floats.length * 4);
  floats.forEach((f, i) => raw.writeFloatLE(f, i * 4));
  return Buffer.concat([
    ...dims.map((d) => pbInt(1, d)),
    pbInt(2, 1),
    pbStr(8, name),
    pbBytes(9, raw),
  ]);
};
const pbNode = (op, inputs, outputs, attrs = []) => Buffer.concat([
  ...inputs.map((s) => pbStr(1, s)),
  ...outputs.map((s) => pbStr(2, s)),
  pbStr(4, op),
  ...attrs.map((a) => pbBytes(5, a)),
]);
function buildMockWd14Onnx(probs, minBytes = 10_000_064) {
  const attrAxes = Buffer.concat([pbStr(1, "axes"), ...[1, 2, 3].map((a) => pbInt(8, a)), pbInt(20, 7)]);
  const attrKeep = Buffer.concat([pbStr(1, "keepdims"), pbInt(3, 0), pbInt(20, 2)]);
  const graph = Buffer.concat([
    pbBytes(1, pbNode("ReduceMean", ["input_1"], ["m"], [attrAxes, attrKeep])),
    pbBytes(1, pbNode("Mul", ["m", "zero"], ["z"])),
    pbBytes(1, pbNode("Add", ["z", "probs"], ["output"])),
    pbStr(2, "wd14_e2e"),
    pbBytes(5, pbFloatTensor("zero", [1], [0.0])),
    pbBytes(5, pbFloatTensor("probs", [1, probs.length], probs)),
    pbBytes(11, pbValueInfo("input_1", [1, 448, 448, 3])),
    pbBytes(12, pbValueInfo("output", [1, probs.length])),
  ]);
  const opset = Buffer.concat([pbStr(1, ""), pbInt(2, 13)]);
  const base = Buffer.concat([pbInt(1, 7), pbBytes(7, graph), pbBytes(8, opset)]);
  const padLen = Math.max(0, minBytes - base.length);
  const pad = Buffer.alloc(padLen, 0x20);
  return Buffer.concat([base, pbBytes(12, pad)]);
}

// Build a PNG containing a `sngtoo` iTXt metadata chunk right after IHDR.
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function embedSngtooMeta(png, metaObj) {
  const json = Buffer.from(JSON.stringify(metaObj), "utf8");
  const keyword = Buffer.from("sngtoo", "ascii");
  const data = Buffer.concat([keyword, Buffer.from([0, 0, 0, 0, 0]), json]);
  const type = Buffer.from("iTXt", "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
  const chunk = Buffer.concat([len, type, data, crcBuf]);
  // IHDR ends at byte 8 (sig) + 4 (len) + 4 (type) + 13 (data) + 4 (crc) = 33
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

const fixture = createFixtureDir("wd14");
const cfg = writeFixtureConfig(fixture);
const plainPath = join(cfg.outputDir, "plain_ref.png");
const metaPath = join(cfg.outputDir, "sngtoo_meta.png");
const embeddedMeta = {
  prompt: "1girl, silver hair, starry sky, masterpiece",
  negativePrompt: "lowres, blurry",
  recipe: "anima",
  modelLabel: "TestModel",
  modelSlots: {},
  width: 832,
  height: 1216,
  steps: 24,
  cfgScale: 4.5,
  samplingMethod: "euler",
  scheduler: "discrete",
  clipSkip: -1,
  seed: 12345,
  loras: [],
  strength: 0.65,
  createdAt: new Date().toISOString(),
};
writeFileSync(plainPath, TINY_PNG);
writeFileSync(metaPath, embedSngtooMeta(TINY_PNG, embeddedMeta));

const shotOut = process.argv[2] ?? artifactPath("e2e-wd14-interrogate.png");
const metaShotOut = shotOut.replace(/\.png$/i, "-meta-guard.png");
const pathsShotOut = shotOut.replace(/\.png$/i, "-settings-paths.png");
const app = await launchApp({ label: "wd14-interrogate", cwd: fixture, cleanupDir: fixture });

try {
  await waitForAppReady(app);

  // 1. Prompt header button placement, alignment (<= 0.5px), and >=24x24 target size.
  const headerGeom = await app.exec(`(() => {
    const tagBtn = document.querySelector('[aria-label="從圖片反推提示詞"]');
    const eyeBtn = document.querySelector('[aria-label="合併預覽"]');
    const addBtn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新增圖層');
    if (!tagBtn || !eyeBtn || !addBtn) return null;
    const rT = tagBtn.getBoundingClientRect();
    const rE = eyeBtn.getBoundingClientRect();
    const rA = addBtn.getBoundingClientRect();
    const cy = (r) => r.top + r.height / 2;
    return {
      tagSize: { w: Math.round(rT.width), h: Math.round(rT.height) },
      deltaEye: Math.abs(cy(rT) - cy(rE)),
      deltaAdd: Math.abs(cy(rT) - cy(rA)),
    };
  })()`);
  app.check(
    "Prompt header Tag button exists, meets >=24x24 hit target, and aligns within 0.5px",
    !!headerGeom && headerGeom.tagSize.w >= 24 && headerGeom.tagSize.h >= 24 && headerGeom.deltaEye <= 0.5 && headerGeom.deltaAdd <= 0.5,
    JSON.stringify(headerGeom),
  );

  // 2. Backend status + inspect_image_meta checks.
  await app.exec(`window.__e2eWd14 = {};
    Promise.all([
      window.__TAURI_INTERNALS__.invoke('get_preprocessors_status'),
      window.__TAURI_INTERNALS__.invoke('inspect_image_meta', { image: null, filePath: ${JSON.stringify(plainPath)} }),
      window.__TAURI_INTERNALS__.invoke('inspect_image_meta', { image: null, filePath: ${JSON.stringify(metaPath)} }),
    ]).then(([st, plainMeta, withMeta]) => { window.__e2eWd14 = { done: true, st, plainMeta, withMeta }; })
      .catch(e => { window.__e2eWd14 = { done: true, err: String(e) }; });
    return true;`);
  const backendCheck = await app.poll("backend wd14/meta checks", `return window.__e2eWd14?.done ? window.__e2eWd14 : null;`, 10000);
  app.check(
    "get_preprocessors_status reports wd14=false when model files are absent",
    !backendCheck.err && backendCheck.st?.wd14 === false,
    JSON.stringify(backendCheck.st),
  );
  app.check(
    "inspect_image_meta returns null for plain PNG and prompt metadata for Sngtoo PNG",
    !backendCheck.err && backendCheck.plainMeta === null && backendCheck.withMeta?.prompt === embeddedMeta.prompt,
    JSON.stringify({ plain: backendCheck.plainMeta, withMetaPrompt: backendCheck.withMeta?.prompt }),
  );

  // 3. Settings -> Paths shows WD14 Tagger row with Download button and filenames.
  await app.openSettings("路徑");
  await app.poll(
    "Paths WD14 row",
    `return document.querySelector('[role=dialog]')?.innerText.includes('wd14_tagger.onnx');`,
    10000,
  );
  const pathsRow = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    const sec = [...(dlg?.querySelectorAll('section') ?? [])].find(s => s.innerText.includes('ONNX 前處理器'));
    const row = [...(sec?.querySelectorAll(':scope > div.divide-y > div') ?? [])].find(r => r.innerText.includes('wd14_tagger.onnx'));
    return row ? {
      text: row.innerText,
      hasCsv: row.innerText.includes('wd14_tagger.csv'),
      hasDownload: [...row.querySelectorAll('button')].some(b => b.textContent.trim() === '下載'),
    } : null;
  })()`);
  app.check(
    "Settings -> Paths displays WD14 Tagger row with onnx/csv filenames and Download button",
    !!pathsRow && pathsRow.hasCsv && pathsRow.hasDownload,
    JSON.stringify(pathsRow),
  );
  const pathsShotOk = await app.captureScreenshot(pathsShotOut);
  app.check("Settings -> Paths WD14 screenshot captured", pathsShotOk, pathsShotOut);
  await app.clickDialogButton("取消");
  await sleep(250);

  // 4. Gallery right-click menu: shows Interrogate ONLY for plain PNG, NOT for Sngtoo metadata PNG.
  await app.clickButton("圖庫");
  await app.poll("gallery items loaded", `return document.querySelectorAll('img[alt="plain_ref.png"], img[alt="sngtoo_meta.png"]').length >= 2;`, 10000);
  const checkContextMenu = async (altName) => {
    await app.exec(`(() => {
      const img = document.querySelector(${JSON.stringify(`img[alt=${JSON.stringify(altName)}]`)});
      const r = img.getBoundingClientRect();
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
      return true;
    })()`);
    await app.poll(`context menu for ${altName}`, `return !!document.querySelector('[role=menu]');`, 5000);
    const items = await app.exec(`return [...document.querySelectorAll('[role=menu] [role=menuitem]')].map(el => el.textContent.trim());`);
    await app.dispatchKey({ key: "Escape" });
    await sleep(150);
    return items;
  };
  const metaMenuItems = await checkContextMenu("sngtoo_meta.png");
  const plainMenuItems = await checkContextMenu("plain_ref.png");
  app.check(
    "Gallery context menu hides Interrogate for image with prompt metadata and shows Open in new file",
    metaMenuItems.includes("在新檔案開啟") && !metaMenuItems.includes("反推提示詞…"),
    JSON.stringify(metaMenuItems),
  );
  app.check(
    "Gallery context menu shows Interrogate for image without prompt metadata",
    plainMenuItems.includes("反推提示詞…") && !plainMenuItems.includes("在新檔案開啟"),
    JSON.stringify(plainMenuItems),
  );

  // 5. Return to Create mode, open Interrogate modal from Prompt header -> missing-model guidance works.
  await app.clickButton("文生圖");
  await sleep(250);
  await app.clickByAria("從圖片反推提示詞");
  await app.poll("interrogate modal open", `return [...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '圖片反推提示詞');`, 5000);
  const missingState = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    return {
      hasMissingTitle: dlg?.innerText.includes('尚未安裝 WD14 反推模型') ?? false,
      hasOpenSettings: [...(dlg?.querySelectorAll('button') ?? [])].some(b => b.textContent.trim() === '前往設定 → 路徑'),
      hasDropButton: dlg?.innerText.includes('拖放外部圖片、選檔或貼上') ?? false,
    };
  })()`);
  app.check(
    "Interrogate modal opens in external-image-first layout and guides to Settings -> Paths when model is missing",
    missingState.hasMissingTitle && missingState.hasOpenSettings && missingState.hasDropButton,
    JSON.stringify(missingState),
  );

  // 6. Drop a Sngtoo PNG with metadata into the modal -> shows metadata guard (does NOT run WD14).
  const metaPngBase64 = embedSngtooMeta(TINY_PNG, embeddedMeta).toString("base64");
  await app.exec(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(metaPngBase64)}), c => c.charCodeAt(0));
    const file = new File([bytes], 'sngtoo_meta.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    const input = dlg.querySelector('input[type=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await app.poll(
    "metadata guard displayed",
    `return document.querySelector('[role=dialog]')?.innerText.includes('這張圖片已內嵌 Sngtoo 生成設定。');`,
    8000,
  );
  const metaGuard = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    return {
      showsOriginalPrompt: dlg?.innerText.includes(${JSON.stringify(embeddedMeta.prompt)}) ?? false,
      hasCopyOriginal: [...(dlg?.querySelectorAll('button') ?? [])].some(b => b.textContent.trim() === '複製原始提示詞'),
      hasOpenNewFile: [...(dlg?.querySelectorAll('button') ?? [])].some(b => b.textContent.trim() === '在新檔案開啟'),
      hasRunAnyway: [...(dlg?.querySelectorAll('button') ?? [])].some(b => b.textContent.trim() === '仍要執行反推'),
    };
  })()`);
  app.check(
    "Dropping Sngtoo PNG triggers metadata-first guard with original prompt, Copy, Open in new file, and Run anyway",
    metaGuard.showsOriginalPrompt && metaGuard.hasCopyOriginal && metaGuard.hasOpenNewFile && metaGuard.hasRunAnyway,
    JSON.stringify(metaGuard),
  );
  const metaShotOk = await app.captureScreenshot(metaShotOut);
  app.check("Metadata guard screenshot captured", metaShotOk, metaShotOut);
  await app.dispatchKey({ key: "Escape" });
  await sleep(250);

  // 7. Write a real ONNX model + CSV into fixture/engine/preprocessors so tract-onnx executes
  //    end-to-end with zero mocks: verify Settings -> Paths "Installed", real interrogate_image,
  //    SHA-256 caching, chip toggles, character switch, threshold filtering, and Add as layer.
  const prepDir = join(cfg.engineDir, "preprocessors");
  mkdirSync(prepDir, { recursive: true });
  const wd14Csv = [
    "tag_id,name,category,count",
    "0,general,9,0",
    "1,hatsune_miku_(vocaloid),4,250000",
    "2,1girl,0,5000000",
    "3,solo,0,4000000",
    "4,twintails,0,2000000",
    "5,aqua_hair,0,1500000",
    "6,school_uniform,0,1200000",
    "7,simple_background,0,900000",
  ].join("\n") + "\n";
  const wd14Probs = [0.98, 0.94, 0.99, 0.96, 0.91, 0.87, 0.72, 0.25];
  writeFileSync(join(prepDir, "wd14_tagger.csv"), wd14Csv);
  writeFileSync(join(prepDir, "wd14_tagger.onnx"), buildMockWd14Onnx(wd14Probs));

  await app.openSettings("路徑");
  await app.poll(
    "Paths WD14 installed state",
    `return [...document.querySelectorAll('[role=dialog] section')].some(s => s.innerText.includes('wd14_tagger.onnx') && s.innerText.includes('已安裝'));`,
    10000,
  );
  app.check("Settings -> Paths reports WD14 as Installed once both onnx and csv files exist", true);
  await app.clickDialogButton("取消");
  await sleep(250);

  const plainPngBase64 = TINY_PNG.toString("base64");
  await app.clickByAria("從圖片反推提示詞");
  await app.poll("interrogate modal open for tag test", `return [...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '圖片反推提示詞');`, 5000);
  await app.exec(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(plainPngBase64)}), c => c.charCodeAt(0));
    const file = new File([bytes], 'external_ref.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    const input = dlg.querySelector('input[type=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await app.poll("tags rendered", `return document.querySelector('[role=dialog]')?.innerText.includes('twintails');`, 15000);

  // Verify backend SHA-256 cache hits on second interrogate_image call for the same image.
  await app.exec(`window.__e2eWd14Cache = null;
    window.__TAURI_INTERNALS__.invoke('interrogate_image', { image: null, filePath: ${JSON.stringify(plainPath)} })
      .then(r => { window.__e2eWd14Cache = r; })
      .catch(e => { window.__e2eWd14Cache = { err: String(e) }; });
    return true;`);
  const cacheHit = await app.poll("wd14 cache check", `return window.__e2eWd14Cache;`, 10000);
  app.check(
    "interrogate_image caches result by image SHA-256 on repeat inference",
    !cacheHit.err && cacheHit.cached === true && cacheHit.tags?.length === 8,
    JSON.stringify({ cached: cacheHit.cached, tagCount: cacheHit.tags?.length, err: cacheHit.err }),
  );
  const tagState = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    const chips = [...dlg.querySelectorAll('button[aria-pressed]')].filter(b => b.innerText.includes('%'));
    const labels = chips.map(c => c.innerText.replace(/\\s+/g, ' ').trim());
    return {
      count: chips.length,
      labels,
      hasRatingExcluded: !labels.some(l => l.startsWith('general ')),
      hasBelowThresholdExcluded: !labels.some(l => l.startsWith('simple background')),
    };
  })()`);
  app.check(
    "WD14 tags exclude rating & below-threshold tags and display character + general chips",
    tagState.count === 6 && tagState.hasRatingExcluded && tagState.hasBelowThresholdExcluded,
    JSON.stringify(tagState),
  );

  // Capture screenshot of the full interactive Interrogate Modal with tags!
  const modalShotOk = await app.captureScreenshot(shotOut);
  app.check("Interrogate modal screenshot captured", modalShotOk, shotOut);

  // Toggle off 'school uniform', toggle character switch off, then click '新增為圖層'
  await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '圖片反推提示詞'));
    const chip = [...dlg.querySelectorAll('button[aria-pressed]')].find(b => b.innerText.includes('school uniform'));
    chip?.click();
    const sw = dlg.querySelector('[role=switch][aria-label="角色標籤"]');
    sw?.click();
    return true;
  })()`);
  await sleep(200);
  await app.clickDialogButton("新增為圖層");
  await sleep(300);
  const appliedPrompt = await app.exec(`(() => {
    const ta = document.querySelector('textarea[aria-label="反推標籤"]');
    return ta ? ta.value : null;
  })()`);
  app.check(
    "Add as layer inserts toggled general tags into a new '反推標籤' prompt layer",
    appliedPrompt === "1girl, solo, twintails, aqua hair",
    JSON.stringify(appliedPrompt),
  );
} catch (e) {
  const dlgText = await app.exec(`return document.querySelector('[role=dialog]')?.innerText ?? '';`).catch(() => "");
  app.check("wd14-interrogate e2e completed without exception", false, `${String(e?.message ?? e).slice(0, 300)} | dlg=${JSON.stringify(dlgText.slice(0, 300))}`);
}

finish(app, "wd14-interrogate");
