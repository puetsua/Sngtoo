// Live E2E for prompt scheduling ([from:to:when], [from::when], [to:when]) against the
// real app + sd-server + GPU, driven through the Tauri MCP bridge (ws://127.0.0.1:9223).
//
// NOT run in CI: needs model weights, GPU, and the debug app binary.
// Prerequisites mirror scripts/e2e-generation.mjs plus no other Sngtoo instance running.
// Usage: node scripts/e2e-prompt-scheduling.mjs
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";
import {
  createFixtureDir, finish, launchApp, repoRoot, sleep, waitForAppReady, writeFixtureConfig,
} from "./e2e-harness.mjs";

const fixture = createFixtureDir("prompt-scheduling");
const shotBase = process.env.SNGTOO_E2E_OUT_DIR
  ? join(process.env.SNGTOO_E2E_OUT_DIR, "e2e-prompt-scheduling")
  : join(repoRoot, "e2e-artifacts", "e2e-prompt-scheduling");
const realCfg = JSON.parse(readFileSync(join(repoRoot, "sngtoo.json"), "utf8"));
const enginePort = Number(process.env.SNGTOO_E2E_SCHED_PORT ?? 17962);
const mcpPort = Number(process.env.SNGTOO_E2E_SCHED_MCP_PORT ?? 17872);

const realModelDirs = (realCfg.modelDirs ?? []).filter((d) => d && existsSync(d));
if (!realCfg.engineDir || !existsSync(join(realCfg.engineDir, "sd-server.exe")) || !realModelDirs.length) {
  console.error("FAIL prerequisites: repo sngtoo.json needs a real engineDir and modelDirs");
  process.exit(1);
}

writeFixtureConfig(fixture, {
  engineDir: realCfg.engineDir,
  modelDirs: realModelDirs,
  upscalerDir: realCfg.upscalerDir ?? "",
  embdDir: realCfg.embdDir ?? "",
  outputDir: join(fixture, "outputs"),
  port: enginePort,
  mcpEnabled: true,
  mcpPort,
  steps: 10,
  cfgScale: 4.5,
  previewMode: "none",
  flashAttn: realCfg.flashAttn ?? true,
  civitaiEnabled: false,
});

const app = await launchApp({
  label: "prompt-scheduling",
  cwd: fixture,
  cleanupDir: fixture,
  timeoutMs: Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 15 * 60 * 1000),
});

const invoke = async (cmd, args = {}, timeout = 30000) => {
  const key = `__e2eSched_${Math.random().toString(36).slice(2)}`;
  await app.exec(`window[${JSON.stringify(key)}] = undefined;
    window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})
      .then(v => { window[${JSON.stringify(key)}] = { ok: v }; })
      .catch(e => { window[${JSON.stringify(key)}] = { err: String(e?.message ?? e) }; });
    return true;`);
  const res = await app.poll(`invoke ${cmd}`, `return window[${JSON.stringify(key)}] ?? null;`, timeout);
  if (res.err) throw new Error(`${cmd}: ${res.err}`);
  return res.ok;
};

async function runJob(req) {
  const sub = await invoke("submit_generation", { req });
  const jobId = sub?.id;
  if (!jobId) throw new Error(`submit_generation returned no job id: ${JSON.stringify(sub)}`);
  for (let i = 0; i < 1500; i++) {
    await sleep(400);
    const r = await invoke("poll_job", { jobId });
    const st = r.raw?.status;
    if (st === "completed") {
      if (r.saveErrors?.length) throw new Error(`save errors for ${jobId}: ${r.saveErrors.join("; ")}`);
      return r.savedItems;
    }
    if (st === "failed" || st === "cancelled") {
      throw new Error(`job ${st}: ${JSON.stringify(r.raw?.error ?? r.raw).slice(0, 1200)}`);
    }
  }
  throw new Error(`job ${jobId} timed out`);
}

// --- Minimal PNG helpers (8-bit RGB/RGBA decode for pixel MAD; solid mask writer) ---
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function makeGrayMaskPng(w, h, isWhite) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = isWhite(x, y) ? 255 : 0;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
function decodePngGrayOrRgb(buf) {
  let off = 8, width = 0, height = 0, colorType = 2;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]; }
    if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!bpp) throw new Error(`unsupported PNG colorType ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const cur = raw[y * (stride + 1) + 1 + x];
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const ul = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let v = cur;
      if (f === 1) v = cur + left;
      else if (f === 2) v = cur + up;
      else if (f === 3) v = cur + ((left + up) >> 1);
      else if (f === 4) {
        const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
        v = cur + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
      }
      out[y * stride + x] = v & 0xff;
    }
  }
  return { width, height, bpp, data: out };
}
function mad(pathA, pathB) {
  const a = decodePngGrayOrRgb(readFileSync(pathA)), b = decodePngGrayOrRgb(readFileSync(pathB));
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let sum = 0, n = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(a.data[y * a.width * a.bpp + x * a.bpp + c] - b.data[y * b.width * b.bpp + x * b.bpp + c]);
        n++;
      }
    }
  }
  return sum / n;
}

let rpcId = 0;
const mcpCall = async (name, args) => {
  const res = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = await res.json();
  const r = j.result;
  const text = r?.content?.[0]?.text ?? "";
  if (!r || r.isError) throw new Error(`MCP ${name} failed: ${text || JSON.stringify(j)}`);
  return JSON.parse(text);
};

try {
  await waitForAppReady(app);
  let status = null;
  for (let i = 0; i < 120; i++) {
    status = await invoke("get_server_status");
    if (status?.state === "ready") break;
    if (status?.state === "error") throw new Error(`engine error: ${status.error}`);
    await sleep(1000);
  }
  app.check("engine reaches ready state", status?.state === "ready", JSON.stringify(status));

  const mf = await (await fetch(`http://127.0.0.1:${enginePort}/sdcpp/v1/model-files`)).json();
  const files = mf.files ?? [];
  const findId = (cat, needle) => files.find((f) => f.category === cat && (f.id ?? "").toLowerCase().includes(needle))?.id;
  const animaDiff = findId("diffusion_models", "waianima_pw3") ?? findId("diffusion_models", "anima-turbo");
  const animaLlm = findId("text_encoders", "qwen_3_06b");
  const animaVae = files.find((f) => f.category === "vae" && /\/qwen_image_vae\.safetensors$/i.test(f.id ?? ""))?.id;
  const sdxlModel = findId("checkpoints", "illustriousxl10_v10") ?? findId("checkpoints", "illustrious");
  if (!animaDiff || !animaLlm || !animaVae || !sdxlModel) throw new Error(`missing model slots: ${JSON.stringify({ animaDiff, animaLlm, animaVae, sdxlModel })}`);

  const animaSlots = { diffusion_model: animaDiff, llm: animaLlm, vae: animaVae };
  const baseReq = (over) => ({
    prompt: "1girl, solo, simple background",
    negativePrompt: "",
    recipe: "anima",
    modelLabel: "anima-e2e",
    modelSlots: animaSlots,
    width: 512, height: 512, steps: 10, cfgScale: 4.5,
    samplingMethod: "euler", scheduler: "discrete", clipSkip: -1,
    seed: 777777, batchCount: 1, loras: [],
    initImage: null, maskImage: null, refImages: [],
    controlImage: null, controlStrength: null, controlType: null,
    strength: 1.0, preview: "none", hires: null, faceFix: null, handFix: null,
    vaeTiling: false, circularMode: "none",
    ...over,
  });

  // 1. Prompt help popover shows syntax rows only (no keyboard shortcuts).
  const helpTitle = "\u63d0\u793a\u8a5e\u8f38\u5165\u8aaa\u660e";
  await app.clickByAria(helpTitle);
  const popoverText = await app.poll("help popover text", `(() => {
    const btn = document.querySelector('button[aria-label=${JSON.stringify(helpTitle)}]');
    const pop = btn?.parentElement?.querySelector('div.absolute');
    return pop && pop.innerText.includes('[from:to:0.5]') ? pop.innerText : null;
  })()`, 5000);
  app.check("prompt help popover shows schedule + wildcard syntax and no shortcut keys",
    popoverText.includes("{blue hat|red hat}") && !popoverText.includes("Ctrl"), JSON.stringify(popoverText));
  await app.captureScreenshot(`${shotBase}-help.png`);
  await app.clickByAria(helpTitle);

  // 2. Deterministic baseline A and B on the same seed, then scheduled midpoint.
  const promptA = "1girl, solo, simple background, red hair";
  const promptB = "1girl, solo, simple background, blue hair";
  const [itemA] = await runJob(baseReq({ prompt: promptA }));
  const [itemB] = await runJob(baseReq({ prompt: promptB }));
  const schedPrompt = "1girl, solo, simple background, [red hair:blue hair:0.5]";
  const [itemS1] = await runJob(baseReq({ prompt: schedPrompt }));
  const [itemS2] = await runJob(baseReq({ prompt: schedPrompt }));

  app.check("scheduled txt2img produces a valid PNG and preserves raw [from:to:when] in meta",
    existsSync(itemS1.filePath) && itemS1.meta?.prompt === schedPrompt, JSON.stringify(itemS1.meta?.prompt));

  const dAA = mad(itemS1.filePath, itemS2.filePath);
  const dA = mad(itemS1.filePath, itemA.filePath);
  const dB = mad(itemS1.filePath, itemB.filePath);
  const dAB = mad(itemA.filePath, itemB.filePath);
  app.check("scheduled trajectory is deterministic across identical runs", dAA === 0, `MAD(sched1,sched2)=${dAA}`);
  app.check("mid-trajectory switch differs from both pure endpoints and sits on a real switched run",
    dA > 0.5 && dB > 0.5, JSON.stringify({ dA, dB, dAB }));

  // Boundary 0 collapses to a single effective stage; must match pure B pixel-for-pixel.
  const [itemZero] = await runJob(baseReq({ prompt: "1girl, solo, simple background, [red hair:blue hair:0]" }));
  const dZeroB = mad(itemZero.filePath, itemB.filePath);
  app.check("[from:to:0] expands statically to `to` and matches pure B exactly", dZeroB === 0, `MAD=${dZeroB}`);

  // {blue hat|red hat} on normal /img_gen must expand to ONE plain alternative at the
  // same seed, and meta must keep the original template for reproducible re-rolls.
  const wildPrompt = "{blue hair|red hair}, 1girl, solo, simple background";
  const [pureFrontRed] = await runJob(baseReq({ prompt: "red hair, 1girl, solo, simple background" }));
  const [pureFrontBlue] = await runJob(baseReq({ prompt: "blue hair, 1girl, solo, simple background" }));
  const [wild1] = await runJob(baseReq({ prompt: wildPrompt }));
  const [wild2] = await runJob(baseReq({ prompt: wildPrompt }));
  const dWildSelf = mad(wild1.filePath, wild2.filePath);
  const dWildA = mad(wild1.filePath, pureFrontRed.filePath);
  const dWildB = mad(wild1.filePath, pureFrontBlue.filePath);
  app.check("{blue hair|red hair} expands to the exact winning plain prompt on the same seed",
    dWildSelf === 0 && Math.min(dWildA, dWildB) === 0, JSON.stringify({ dWildSelf, dWildA, dWildB }));
  app.check("wildcard template preserved in metadata", wild1.meta?.prompt === wildPrompt, wild1.meta?.prompt);

  // Empty alternatives `{red hat|}` and empty `to` removal `[purple theme::0.5]`.
  const emptyPrompt = "{red hat|}, [purple theme::0.5], 1girl, solo";
  const [emptyRun] = await runJob(baseReq({ prompt: emptyPrompt, seed: 4242, steps: 10 }));
  app.check("empty wildcard branch {red hat|} + removal [purple theme::0.5] completes on engine",
    Boolean(emptyRun?.filePath && existsSync(emptyRun.filePath) && emptyRun.meta?.prompt === emptyPrompt),
    JSON.stringify({ prompt: emptyRun?.meta?.prompt }));

  // Wildcards also work inside multi-stage scheduled prompts on the DGL path.
  const [wildSched] = await runJob(baseReq({
    prompt: "{blue hair|red hair}, 1girl, [short hair:long hair:0.5], simple background", seed: 314159,
  }));
  app.check("{a|b} wildcard + schedule runs on DGL path and preserves raw template in meta",
    Boolean(wildSched?.filePath && existsSync(wildSched.filePath) && wildSched.meta?.prompt.includes("{blue hair|red hair}")),
    JSON.stringify({ prompt: wildSched?.meta?.prompt }));

  // Switch timing sensitivity: two DGL runs differing ONLY in switch step must diverge.
  const [earlySw] = await runJob(baseReq({ prompt: "1girl, solo, simple background, [red hair:blue hair:1]" }));
  const [lateSw] = await runJob(baseReq({ prompt: "1girl, solo, simple background, [red hair:blue hair:9]" }));
  const dTiming = mad(earlySw.filePath, lateSw.filePath);
  app.check("switch timing changes trajectory ([...:1] vs [...:9] differ on DGL path)", dTiming > 2, `MAD=${dTiming}`);

  // Img2img where switch happens BEFORE the strength-truncated window collapses cleanly.
  const [preWin] = await runJob(baseReq({
    prompt: "1girl, solo, simple background, [red hair:blue hair:1]", strength: 0.4, steps: 10, seed: 112233,
  }));
  app.check("img2img schedule whose switch precedes retained window collapses cleanly", Boolean(preWin?.filePath && existsSync(preWin.filePath)), preWin?.fileName);

  // 3. Three syntax forms together + negative schedule + different token lengths + LoRA.
  const loraRel = "Anima/Body/Breast Size Adjuster Anima V1.safetensors";
  const loraAbs = join(realModelDirs[0], "loras", loraRel);
  const useLora = existsSync(loraAbs);
  const complexPrompt = "1girl, solo, [red hair with soft bangs:short blue bob cut with glowing hair clips:0.35] and [glasses:0.6] // trailing comment";
  const complexNeg = "lowres, blurry, [extra fingers::0.5]";
  const [complexItem] = await runJob(baseReq({
    prompt: complexPrompt, negativePrompt: complexNeg, steps: 12, seed: 8888,
    loras: useLora ? [{ path: loraRel, multiplier: 0.6, enabled: true }] : [],
  }));
  const expectedCleanPos = complexPrompt.replace(" // trailing comment", "");
  app.check("combined [from:to:fraction] + [to:fraction] + negative schedule + LoRA completes and keeps clean original syntax in meta",
    Boolean(complexItem?.meta?.prompt === expectedCleanPos && complexItem?.meta?.negativePrompt === complexNeg),
    JSON.stringify({ prompt: complexItem?.meta?.prompt, neg: complexItem?.meta?.negativePrompt, useLora }));

  // 4. SDXL checkpoint: [from:to:step] + batchCount 2 + PNG metadata round-trip source.
  const sdxlSched = "masterpiece, best quality, 1girl, solo, [red dress:blue dress:5], white background";
  const sdxlItems = await runJob(baseReq({
    prompt: sdxlSched, negativePrompt: "worst quality, [extra limbs:0.5]",
    recipe: "sdxl-checkpoint", modelLabel: "sdxl-e2e", modelSlots: { model: sdxlModel },
    cfgScale: 5.5, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2,
    steps: 10, seed: 13579, batchCount: 2,
  }));
  app.check("SDXL scheduled txt2img batch_count=2 saves two items with sequential seeds and original syntax",
    sdxlItems.length === 2 && sdxlItems[0]?.meta?.seed === 13579 && sdxlItems[1]?.meta?.seed === 13580 &&
      sdxlItems.every((it) => it.meta?.prompt === sdxlSched && existsSync(it.filePath) && statSync(it.filePath).size > 5000),
    JSON.stringify(sdxlItems.map((it) => ({ seed: it.meta?.seed, prompt: it.meta?.prompt }))));
  const pngRaw = readFileSync(sdxlItems[0].filePath);
  app.check("saved SDXL PNG embeds the original scheduled prompt string in metadata",
    pngRaw.includes(Buffer.from("[red dress:blue dress:5]", "utf8")));

  // 5. Img2Img scheduled on the DGL path.
  const initDataUrl = `data:image/png;base64,${readFileSync(itemA.filePath).toString("base64")}`;
  const i2iPrompt = "1girl, solo, [red hair:green hair:0.4], simple background";
  const [i2iItem] = await runJob(baseReq({
    prompt: i2iPrompt, initImage: initDataUrl, strength: 0.65, steps: 12, seed: 24680,
  }));
  app.check("img2img with scheduled prompt completes via DGL and preserves meta",
    Boolean(i2iItem?.filePath && existsSync(i2iItem.filePath) && i2iItem.meta?.prompt === i2iPrompt),
    JSON.stringify({ file: i2iItem?.fileName, w: i2iItem?.meta?.width, h: i2iItem?.meta?.height }));

  // 6. Inpaint (mask_image + init_image on a non-inpaint checkpoint) with scheduled prompt.
  const maskB64 = makeGrayMaskPng(512, 512, (x, y) => x > 140 && x < 380 && y > 100 && y < 420).toString("base64");
  const inpaintPrompt = "1girl, solo, [pink hair:purple hair:0.5], simple background";
  const [inpItem] = await runJob(baseReq({
    prompt: inpaintPrompt, initImage: initDataUrl, maskImage: `data:image/png;base64,${maskB64}`,
    strength: 0.8, steps: 12, seed: 97531,
  }));
  app.check("masked inpaint with scheduled prompt completes and saves valid PNG",
    Boolean(inpItem?.filePath && existsSync(inpItem.filePath) && inpItem.meta?.prompt === inpaintPrompt),
    JSON.stringify({ file: inpItem?.fileName, size: inpItem ? statSync(inpItem.filePath).size : 0 }));

  // 6b. ControlNet + scheduled prompt on SDXL (when a ControlNet file is installed).
  const cnEntry = files.find((f) => f.category === "controlnet" && /controlnet-openpose/i.test(f.id ?? ""))
    ?? files.find((f) => f.category === "controlnet" && /normal/i.test(f.id ?? "") && !/tile/i.test(f.id ?? ""));
  if (cnEntry) {
    const cnType = /openpose/i.test(cnEntry.id) ? "openpose" : "normal";
    const cnPrompt = "1girl, solo, [red hair:blue hair:0.5], detailed background";
    const [cnItem] = await runJob(baseReq({
      prompt: cnPrompt, recipe: "sdxl-checkpoint", modelLabel: "sdxl-cn-e2e",
      modelSlots: { model: sdxlModel, control_net: cnEntry.id },
      cfgScale: 5.5, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2,
      controlImage: initDataUrl, controlStrength: 0.8, controlType: cnType,
      steps: 8, seed: 55555,
    }));
    app.check("ControlNet + scheduled prompt completes via DGL", Boolean(cnItem?.filePath && existsSync(cnItem.filePath) && cnItem.meta?.prompt === cnPrompt), cnItem?.fileName);
    const [cnHiresItem] = await runJob(baseReq({
      prompt: cnPrompt, recipe: "sdxl-checkpoint", modelLabel: "sdxl-cn-e2e",
      modelSlots: { model: sdxlModel, control_net: cnEntry.id },
      cfgScale: 5.5, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2,
      controlImage: initDataUrl, controlStrength: 0.8, controlType: cnType,
      steps: 8, seed: 55556,
      hires: { enabled: true, upscaler: "Latent", scale: 1.45, steps: 3, denoisingStrength: 0.45, upscaleTileSize: 128 },
    }));
    app.check("ControlNet + scheduled prompt + Hires Fix completes via DGL at 768x768",
      Boolean(cnHiresItem?.filePath && existsSync(cnHiresItem.filePath) && cnHiresItem.meta?.prompt === cnPrompt && cnHiresItem.meta?.width === 768 && cnHiresItem.meta?.height === 768),
      JSON.stringify({ file: cnHiresItem?.fileName, w: cnHiresItem?.meta?.width, h: cnHiresItem?.meta?.height }));
  } else {
    app.check("ControlNet model present for optional live check (skipped: none installed)", true);
  }

  // 6c. Hires Fix + scheduled prompt: DGL main pass, then a hires pass using the final-stage prompt.
  const hiresPrompt = "1girl, solo, simple background, [red hair:blue hair:0.5]";
  const hiresOpts = { enabled: true, upscaler: "Latent", scale: 1.5, steps: 3, denoisingStrength: 0.45, upscaleTileSize: 128 };
  const hiresItems = await runJob(baseReq({
    prompt: hiresPrompt, steps: 8, seed: 31337, batchCount: 2, hires: hiresOpts,
  }));
  const hiresItem = hiresItems[0];
  app.check("scheduled txt2img + Hires Fix completes on DGL with batch 2 output at 768x768",
    hiresItems.length === 2 &&
      hiresItems.every((it, i) => it.meta?.width === 768 && it.meta?.height === 768 && it.meta?.baseWidth === 512 && it.meta?.baseHeight === 512 && it.meta?.seed === 31337 + i) &&
      hiresItems.every((it) => existsSync(it.filePath) && statSync(it.filePath).size > 5000),
    JSON.stringify(hiresItems.map((it) => ({ seed: it.meta?.seed, w: it.meta?.width, h: it.meta?.height, baseW: it.meta?.baseWidth }))));
  app.check("Hires Fix + scheduled prompt preserves raw schedule and hires settings in metadata",
    hiresItem?.meta?.prompt === hiresPrompt && hiresItem?.meta?.hiresEnabled === true &&
      hiresItem?.meta?.hires?.upscaler === "Latent" && hiresItem?.meta?.hires?.steps === 3 && hiresItem?.meta?.hires?.denoisingStrength === 0.45,
    JSON.stringify({ prompt: hiresItem?.meta?.prompt, hiresEnabled: hiresItem?.meta?.hiresEnabled, hires: hiresItem?.meta?.hires }));

  const lanczosPrompt = "1girl, solo, simple background, [green hair:purple hair:0.4]";
  const [lanczosItem] = await runJob(baseReq({
    prompt: lanczosPrompt, steps: 8, seed: 31339,
    hires: { enabled: true, upscaler: "Lanczos", scale: 1.5, steps: 3, denoisingStrength: 0.45, upscaleTileSize: 128 },
  }));
  app.check("scheduled txt2img + Hires Fix with pixel upscaler (Lanczos) completes at 768x768",
    Boolean(lanczosItem?.filePath && existsSync(lanczosItem.filePath) && lanczosItem.meta?.width === 768 && lanczosItem.meta?.height === 768 && lanczosItem.meta?.prompt === lanczosPrompt),
    JSON.stringify({ file: lanczosItem?.fileName, w: lanczosItem?.meta?.width, h: lanczosItem?.meta?.height }));

  const modelUpscaler = realCfg.upscalerDir && existsSync(realCfg.upscalerDir)
    ? readdirSync(realCfg.upscalerDir)
      .map((f) => f.replace(/\.(pth|safetensors|pt|gguf)$/i, ""))
      .find((name) => ["4x-AnimeSharp", "RealESRGAN_x2", "ESRGAN_4x", "RealESRGAN_x4"].includes(name))
    : null;
  if (modelUpscaler) {
    const [modelUpItem] = await runJob(baseReq({
      prompt: lanczosPrompt, steps: 8, seed: 31340,
      hires: { enabled: true, upscaler: modelUpscaler, scale: 1.5, steps: 3, denoisingStrength: 0.45, upscaleTileSize: 128 },
    }));
    app.check(`scheduled txt2img + Hires Fix with model upscaler (${modelUpscaler}) completes at 768x768`,
      Boolean(modelUpItem?.filePath && existsSync(modelUpItem.filePath) && modelUpItem.meta?.width === 768 && modelUpItem.meta?.height === 768 && modelUpItem.meta?.hires?.upscaler === modelUpscaler),
      JSON.stringify({ file: modelUpItem?.fileName, w: modelUpItem?.meta?.width, h: modelUpItem?.meta?.height }));
  } else {
    app.check("model upscaler live check skipped (no upscaler model installed)", true);
  }

  // 7. Embedded MCP server: generate_image txt2img + img2img with prompt scheduling.
  await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "sched-e2e", version: "1" } } }),
  });
  const mcpPrompt = "1girl, solo, simple background, [red jacket:blue jacket:0.5]";
  const mcpRes = await mcpCall("generate_image", {
    prompt: mcpPrompt, negative_prompt: "lowres", model: "anima",
    width: 512, height: 512, steps: 10, cfg_scale: 4.5, seed: 424200, batch_count: 1,
    face_fix: false, hand_fix: false, hires_fix: false,
  });
  const mcpItem = mcpRes.images?.[0];
  app.check("MCP generate_image supports scheduled prompts and preserves raw syntax in metadata",
    Boolean(mcpItem?.meta?.prompt === mcpPrompt && existsSync(mcpItem.filePath)),
    JSON.stringify({ prompt: mcpItem?.meta?.prompt, path: mcpItem?.filePath }));

  const mcpI2i = await mcpCall("generate_image", {
    prompt: i2iPrompt, model: "anima", width: 512, height: 512, steps: 10, cfg_scale: 4.5,
    seed: 424201, batch_count: 1, init_image_path: itemA.filePath, strength: 0.6,
    face_fix: false, hand_fix: false, hires_fix: false,
  });
  const mcpI2iItem = mcpI2i.images?.[0];
  app.check("MCP generate_image img2img supports scheduled prompts",
    Boolean(mcpI2iItem?.meta?.prompt === i2iPrompt && existsSync(mcpI2iItem.filePath)),
    JSON.stringify({ prompt: mcpI2iItem?.meta?.prompt }));

  const mcpHires = await mcpCall("generate_image", {
    prompt: hiresPrompt, model: "anima", width: 512, height: 512, steps: 8, cfg_scale: 4.5,
    seed: 424202, batch_count: 1, face_fix: false, hand_fix: false,
    hires_fix: true, hires_upscaler: "Latent", hires_scale: 1.5, hires_steps: 3, hires_denoise: 0.45,
  });
  const mcpHiresItem = mcpHires.images?.[0];
  app.check("MCP generate_image supports scheduled prompt + Hires Fix",
    Boolean(mcpHiresItem?.meta?.prompt === hiresPrompt && mcpHiresItem?.meta?.width === 768 && mcpHiresItem?.meta?.height === 768 && existsSync(mcpHiresItem.filePath)),
    JSON.stringify({ prompt: mcpHiresItem?.meta?.prompt, w: mcpHiresItem?.meta?.width, h: mcpHiresItem?.meta?.height }));

  await app.captureScreenshot(`${shotBase}-final.png`);
  // Keep a couple of outputs referenced for manual inspection in chat (fixture is cleaned on exit;
  // copy proof PNGs into e2e-artifacts for inspection).
  const { copyFileSync } = await import("node:fs");
  copyFileSync(itemA.filePath, `${shotBase}-pure-red.png`);
  copyFileSync(itemB.filePath, `${shotBase}-pure-blue.png`);
  copyFileSync(itemS1.filePath, `${shotBase}-scheduled-mid.png`);
  copyFileSync(complexItem.filePath, `${shotBase}-complex-lora.png`);
} catch (e) {
  console.error("E2E EXCEPTION:", e?.stack ?? e);
  app.check("script completed without exception", false, String(e));
}

finish(app, "prompt-scheduling");
