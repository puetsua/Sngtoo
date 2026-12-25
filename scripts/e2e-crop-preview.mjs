// E2E verification for the face/hand crop preview, against the real app
// through its bundled Tauri MCP bridge (tauri-plugin-mcp-bridge, ws://127.0.0.1:9223).
// Drives the real UI via execute_js DOM clicks — no OS mouse involved.
//
// Prerequisites:
//   - vite dev server serving the frontend on :1420 (`npm run dev`)
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP to another build)
//   - a detection fixture PNG with a detectable face or hand (pass it as an
//     argument, or it falls back to the newest PNG under outputs/), plus at
//     least one other gallery image for the image-switch clearing check
//   - installed detailer models: face_seg_y11n, face_yolov8n, hand_seg_y26m,
//     hand_yolov8n
//   - app UI language zh-TW (selectors match zh-TW labels)
//   - no other Sngtoo instance running (single-instance plugin)
// Usage: node scripts/e2e-crop-preview.mjs [fixturePng] [screenshotOut]
import { execSync, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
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
const fixtureStem = basename(fixture).replace(/\.[^.]+$/, "");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

// Overall watchdog: a stuck poll can never hang the run indefinitely.
// Override with SNGTOO_E2E_TIMEOUT_MS if a slower machine needs more time.
const overallTimeoutMs = Number(process.env.SNGTOO_E2E_TIMEOUT_MS ?? 8 * 60 * 1000);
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

// --- connect to the Tauri MCP bridge, launching the app only if needed ---
// Reuses an already-running app (e.g. the dev instance) so we don't spawn a
// second instance or steal focus from the user's window.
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
  for (let i = 0; i < 60 && !ws; i++) {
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
      const v = await (typeof script === "function" ? script() : exec(script));
      if (v) return v;
      await sleep(500);
    }
    throw new Error(`timeout waiting for ${name}`);
  };

  // 1. App mounted, IPC present. With restore enabled the app may show the
  // welcome restore skeleton first and enter the workspace on its own; with
  // restore disabled or no session it stays on the normal welcome screen.
  await poll(
    "app mounted",
    `return !!window.__TAURI_INTERNALS__?.invoke && (document.body.innerText.includes('文生圖') || document.body.innerText.includes('新增檔案') || document.body.innerText.includes('正在還原上次的工作'));`,
  );
  await poll(
    "welcome or workspace ready",
    `(() => { const txt = document.body.innerText; return (txt.includes('文生圖') && !!document.querySelector('[role=tab]')) || (document.querySelector('[data-restore-loading]') === null && txt.includes('新增檔案')); })()`,
    30000,
  );
  await exec(`(() => {
    if (document.querySelector('[role=tab]')) return true;
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('新增檔案'));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  await poll(
    "workspace ready",
    `return document.body.innerText.includes('文生圖') && !!document.querySelector('[role=tab]');`,
  );
  check("app mounted, Tauri IPC present", true);

  // 2. Backend command e2e on the fixture image.
  await exec(`window.__e2eR = undefined;
    window.__TAURI_INTERNALS__.invoke('detect_detailer_crops_cmd', { req: {
      filePath: ${JSON.stringify(fixture)},
      faceFix: { enabled: true, confidence: 0.35, denoisingStrength: 0.38, steps: 16, padding: 1.55, cropSize: 768, maxDetections: 3, promptOverride: '', model: 'face_seg_y11n.onnx' },
      handFix: { enabled: true, confidence: 0.30, denoisingStrength: 0.42, steps: 18, padding: 1.75, cropSize: 768, maxDetections: 4, promptOverride: '', model: 'hand_seg_y26m.onnx' },
    }}).then(v => { window.__e2eR = v; }).catch(e => { window.__e2eR = { error: String(e) }; });
    return true;`);
  const backend = await poll("backend detect result", `return window.__e2eR ?? null;`, 45000);
  check(
    "backend detect_detailer_crops_cmd returns seg crops with boxes + shape masks",
    Array.isArray(backend?.crops) &&
      backend.crops.length >= 1 &&
      backend.crops.every((c) => c.boxW > 0 && c.boxH > 0) &&
      backend.crops.some((c) => typeof c.maskPng === "string" && c.maskPng.length > 200),
    `crops=${JSON.stringify((backend?.crops ?? []).map((c) => ({ kind: c.kind, boxW: c.boxW, boxH: c.boxH, maskLen: c.maskPng?.length ?? 0 })))}`,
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
  const selectFixtureImage = () =>
    exec(`(() => {
      const stem = ${JSON.stringify(fixtureStem)};
      const imgs = [...document.querySelectorAll('img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.width >= 40 && r.height >= 40 && r.top > window.innerHeight * 0.75 && r.bottom <= window.innerHeight + 4;
      });
      const target = imgs.find(img => (img.alt || '').includes(stem));
      if (!target) return false;
      const btn = target.closest('button');
      if (btn && btn.getAttribute('aria-pressed') === 'true') return true;
      (btn ?? target).click();
      return true;
    })()`);
  const selectRecentImage = () =>
    exec(`(() => {
      const imgs = [...document.querySelectorAll('img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.width >= 40 && r.height >= 40 && r.top > window.innerHeight * 0.75 && r.bottom <= window.innerHeight + 4;
      });
      if (!imgs.length) return false;
      // Clicking the already-selected filmstrip item deselects it (activeItem
      // becomes null), so pick a non-selected item and leave a lone selected
      // image untouched.
      const target = imgs.find(img => img.closest('button')?.getAttribute('aria-pressed') !== 'true') ?? imgs[0];
      const btn = target.closest('button');
      if (btn && btn.getAttribute('aria-pressed') === 'true') return true;
      (btn ?? target).click();
      return true;
    })()`);
  const selectTestImage = async () =>
    (await selectFixtureImage()) || (await selectRecentImage());
  const clickTab = async (text) => {
    await clickByText(text);
    await sleep(500);
  };
  const ensureChecked = (labelText) =>
    exec(`(() => {
      const label = [...document.querySelectorAll('label')].find(l => l.textContent.includes(${JSON.stringify(labelText)}));
      const sw = label?.querySelector('[role=switch]');
      if (sw) {
        if (sw.getAttribute('aria-checked') !== 'true') sw.click();
        return true;
      }
      const input = label?.querySelector('input[type=checkbox]');
      if (!input) return false;
      if (!input.checked) input.click();
      return input.checked;
    })()`);
  const ensureFaceChecked = () => ensureChecked("臉部修復");
  const ensureHandChecked = () => ensureChecked("手部修復");
  const overlayState = `(() => {
    const boxes = [...document.querySelectorAll('div')].filter(d => d.className.includes('border-dashed') && d.querySelector(':scope > span'));
    const tags = boxes.map(d => d.querySelector(':scope > span').textContent.trim());
    const hideBtn = [...document.querySelectorAll('button')].some(x => x.textContent.includes('隱藏裁切範圍'));
    return boxes.length >= 1 && tags.some(t => t === 'face' || t === 'hand') ? { boxes: boxes.length, tags, hideBtn } : null;
  })()`;
  const previewEnabled = `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('預覽裁切範圍')); return b && !b.disabled; })()`;

  // 3. Optional live generation (SNGTOO_E2E_LIVE_GENERATE=1): trigger a
  // real txt2img generation with face fix on and verify the crop preview
  // appears automatically on the generating image (no manual button click).
  if (process.env.SNGTOO_E2E_LIVE_GENERATE === "1") {
    await clickTab("文生圖");
    await clickTab("增強");
    await ensureFaceChecked();
    const clicked = await exec(`(() => {
      const b = [...document.querySelectorAll('button')].find(x =>
        !x.disabled && (x.textContent.includes('加入佇列') || x.textContent.includes('開始算圖') || x.textContent.includes('開始生成') || x.textContent.trim() === '生成'));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check("live generation triggered", clicked === true);
    // Sample the preview status pill while the job runs so stage transitions are visible.
    const statusTransitions = [];
    let lastStatus = "";
    const logStatus = async () => {
      const f = await exec(
        `(() => { const el = document.querySelector('[data-preview-status]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`,
      ).catch(() => "");
      if (f && f !== lastStatus) {
        lastStatus = f;
        statusTransitions.push({ sec: Date.now(), text: f });
      }
    };
    try {
      const t0 = Date.now();
      let found = null;
      while (Date.now() - t0 < 360000) {
        await logStatus();
        found = await exec(overlayState);
        if (found) break;
        await sleep(300);
      }
      if (process.env.SNGTOO_E2E_FOOTER_LOG === "1" || process.env.SNGTOO_E2E_STATUS_LOG === "1") {
        for (const tr of statusTransitions) console.log(`STATUS +${((tr.sec - t0) / 1000).toFixed(1)}s ${tr.text}`);
      }
      const statusTexts = statusTransitions.map((tr) => tr.text);
      const rawEnglishStage =
        /Submitting|Preparing|Sampling|VAE Decode|VAE Encode|Encoding|Tiling|Refining Faces|Refining Hands|Working/;
      check(
        "preview status pill shows localized stages during hires generation",
        statusTexts.length > 0 && statusTexts.every((text) => !rawEnglishStage.test(text)),
        statusTexts.filter((text) => rawEnglishStage.test(text)).slice(0, 3).join(" || "),
      );
      check(
        "preview status labels the base pass as Generating and the hires pass as Hires Fix",
        statusTexts.some((text) => text.includes("生成中")) &&
          statusTexts.some((text) => text.includes("高解析修復")) &&
          !statusTexts.some((text) => text.includes("高解析修復") && text.includes("/30")),
        statusTexts.filter((text) => text.includes("生成中") || text.includes("高解析修復")).slice(0, 4).join(" || "),
      );
      check(
        "preview status stays stable during hires sampling (transient Preparing ignored)",
        statusTexts.filter((text) => text.includes("準備中")).length <= 1,
        statusTexts.filter((text) => text.includes("準備中")).join(" || "),
      );
      if (!found) throw new Error("timeout waiting for live auto crop overlay");
      check(
        "live generation: auto crop overlay on generating image",
        found.hideBtn === false,
        JSON.stringify(found),
      );
      // Only the crop being refined right now is shown top-left (with mask).
      const activeState = `(() => {
        const els = [...document.querySelectorAll('[data-active-crop]')];
        const thumb = els[0]?.querySelector('[data-crop-thumb]');
        return els.length === 1 && thumb
          ? { count: els.length, kind: els[0].getAttribute('data-active-crop'), masks: els[0].querySelectorAll('[data-crop-mask]').length, thumbW: Math.round(thumb.getBoundingClientRect().width) }
          : null;
      })()`;
      const active = await poll("active crop thumbnail while refining", activeState, 360000);
      check(
        "live generation: single active-crop thumbnail (168px) with mask while refining",
        active.count === 1 && (active.kind === "face" || active.kind === "hand") && active.masks >= 1 && active.thumbW >= 160,
        JSON.stringify(active),
      );
      const refineStatus = await exec(
        `(() => { const s = document.querySelector('[data-preview-status]'); const f = document.querySelector('footer'); return { status: s ? s.innerText.replace(/\\s+/g, ' ').trim() : '', footer: f ? f.innerText.replace(/\\n/g, ' | ') : '' }; })()`,
      );
      check(
        "preview status detailer stage is localized while refining (footer no longer shows it)",
        !/Refining/i.test(refineStatus.status) &&
          /修復中/.test(refineStatus.status) &&
          !/Refining|修復中|高解析修復|生成中/.test(refineStatus.footer),
        JSON.stringify(refineStatus),
      );
      // Box for the active crop must be on the main image at the same time.
      const both = await poll(
        "active crop box + thumbnail",
        `(() => {
          const boxes = [...document.querySelectorAll('div')].filter(d => d.className.includes('border-dashed') && d.querySelector(':scope > span'));
          const els = [...document.querySelectorAll('[data-active-crop]')];
          return boxes.length >= 1 && els.length === 1
            ? { boxes: boxes.length, kind: els[0].getAttribute('data-active-crop') }
            : null;
        })()`,
        30000,
      );
      check("live generation: active crop box drawn on main image", both.boxes >= 1, JSON.stringify(both));
      // Screenshot while the active crop thumbnail is on screen.
      const liveShot = await send("capture_native_screenshot", { format: "png" });
      const du =
        typeof liveShot.data?.dataUrl === "string"
          ? liveShot.data.dataUrl
          : typeof liveShot.data === "string"
            ? liveShot.data
            : "";
      const b = du.includes(",") ? du.split(",").slice(1).join(",") : du;
      if (liveShot.success && b.length > 1000) {
        writeFileSync(shotOut, Buffer.from(b, "base64"));
        check("live screenshot captured", true, shotOut);
        process.exitCode = failures === 0 ? 0 : 1;
      } else {
        check("live screenshot captured", false, JSON.stringify(liveShot).slice(0, 300));
      }
    } catch (e) {
      check("live generation: auto crop overlay on generating image", false, String(e));
    }
    // Wait for the refine pass to finish before continuing to other checks.
    try {
      await poll(
        "generation finished",
        `(() => {
          const running = [...document.querySelectorAll('button')].some(b => b.textContent.includes('取消'));
          return !running && !document.querySelector('[data-active-crop]');
        })()`,
        180000,
      );
      const leftover = await exec(
        `(() => {
          const thumbs = document.querySelectorAll('[data-active-crop]').length + document.querySelectorAll('[data-crop-thumb]').length;
          const boxes = [...document.querySelectorAll('div')].filter(d => d.className.includes('border-dashed') && d.querySelector(':scope > span')).length;
          return { thumbs, boxes };
        })()`,
      );
      check(
        "after refine: finished image has no crop boxes or thumbnails",
        leftover.thumbs === 0 && leftover.boxes === 0,
        `leftover=${JSON.stringify(leftover)}`,
      );
    } catch (e) {
      check("after refine: no crop thumbnails left on the finished image", false, String(e));
    }
  }

  // 4. Create (txt2img) mode is auto-only: no manual preview button, and a
  // finished/selected image shows no crop boxes (only the in-progress crop
  // being refined is drawn while generating).
  await clickTab("文生圖");
  await clickTab("增強");
  await ensureFaceChecked();
  await ensureHandChecked();
  const modelSelects = await exec(
    `return [...document.querySelectorAll('select')].map(s => ({ value: s.value, options: [...s.options].map(o => o.value) })).filter(s => s.options.some(v => v.includes('face_') || v.includes('hand_')));`,
  );
  check(
    "detailer model selectors list only installed models and default to seg models",
    Array.isArray(modelSelects) &&
      modelSelects.some((s) => s.value === "face_seg_y11n.onnx") &&
      modelSelects.some((s) => s.value === "hand_seg_y26m.onnx") &&
      modelSelects.every((s) => s.options.every((v) => ["face_seg_y11n.onnx", "face_yolov8n.onnx", "hand_seg_y26m.onnx", "hand_yolov8n.onnx"].includes(v))),
    JSON.stringify(modelSelects),
  );
  // Detailer per-part prompt: chips reference prompt layers (pick + remove).
  const promptInputs = await exec(
    `return document.querySelectorAll('[data-detailer-prompt]').length;`,
  );
  let chipOk = false;
  let chipDetail = "";
  try {
    const opened = await exec(`(() => {
      const box = document.querySelector('[data-detailer-prompt="face"]');
      if (!box) return null;
      if (box.querySelector('[data-layer-option]')) return true;
      const btn = [...box.querySelectorAll('button')].find(b => b.textContent.trim() === '加入圖層');
      if (!btn) return null;
      btn.click();
      return true;
    })()`);
    const option = await poll(
      "layer picker option",
      `(() => {
        const box = document.querySelector('[data-detailer-prompt="face"]');
        const opt = box?.querySelector('[data-layer-option][aria-pressed="false"]');
        return opt ? opt.getAttribute('data-layer-option') : null;
      })()`,
      10000,
    );
    await exec(`(() => {
      const box = document.querySelector('[data-detailer-prompt="face"]');
      box?.querySelector(${JSON.stringify(`[data-layer-option="${option}"]`)})?.click();
      return true;
    })()`);
    const added = await exec(`
      const box = document.querySelector('[data-detailer-prompt="face"]');
      return !!box?.querySelector(${JSON.stringify(`[data-layer-chip="${option}"]`)});`);
    await exec(`(() => {
      const box = document.querySelector('[data-detailer-prompt="face"]');
      const chip = box?.querySelector(${JSON.stringify(`[data-layer-chip="${option}"]`)});
      chip?.querySelector('button')?.click();
      return true;
    })()`);
    const removed = await exec(`
      const box = document.querySelector('[data-detailer-prompt="face"]');
      return !box?.querySelector(${JSON.stringify(`[data-layer-chip="${option}"]`)});`);
    // Leave the layer picker closed for the next steps.
    await exec(`(() => {
      const box = document.querySelector('[data-detailer-prompt="face"]');
      const btn = box && [...box.querySelectorAll('button')].find(b => b.textContent.trim() === '加入圖層');
      if (btn && btn.getAttribute('aria-expanded') === 'true') btn.click();
      return true;
    })()`);
    chipOk = opened === true && added === true && removed === true;
    chipDetail = JSON.stringify({ opened, option, added, removed });
  } catch (e) {
    chipDetail = String(e);
  }
  check(
    "detailer prompt field has layer chips (pick layer + remove)",
    promptInputs >= 2 && chipOk,
    `inputs=${promptInputs} ${chipDetail}`,
  );

  const hasCreatePreviewBtn = await exec(
    `return [...document.querySelectorAll('button')].some(x => x.textContent.includes('預覽裁切範圍'));`,
  );
  check("create mode: no manual preview button (auto-only)", hasCreatePreviewBtn === false);
  await selectTestImage();
  await sleep(1500);
  {
    const idle = await exec(
      `(() => {
        const boxes = [...document.querySelectorAll('div')].filter(d => d.className.includes('border-dashed') && d.querySelector(':scope > span')).length;
        const thumbs = document.querySelectorAll('[data-active-crop]').length + document.querySelectorAll('[data-crop-thumb]').length;
        return { boxes, thumbs };
      })()`,
    );
    check(
      "create mode: selected image shows no crop boxes or thumbnails",
      idle.boxes === 0 && idle.thumbs === 0,
      JSON.stringify(idle),
    );
  }

  // 4. Inpaint > Auto-detect flow (formerly the Refine mode).
  await clickTab("重繪");
  const refinePromptTab = await exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '提示詞' && x.className.includes('py-1.5'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(400);
  const refinePromptShown = await exec(`return !!document.querySelector('textarea')`);
  const backToRefine = await exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '重繪' && x.className.includes('py-1.5'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(400);
  check(
    "refine mode: Prompt tab shows the prompt layers editor",
    refinePromptTab === true && refinePromptShown === true && backToRefine === true,
    JSON.stringify({ refinePromptTab, refinePromptShown, backToRefine }),
  );
  await clickByText("自動偵測");
  await sleep(400);
  await ensureFaceChecked();
  await ensureHandChecked();
  await poll("recent refine image selected", selectTestImage, 30000);
  await poll("refine preview button enabled", previewEnabled, 300000);
  await clickByText("預覽裁切範圍");
  try {
    const found = await poll("refine-mode overlay", overlayState, 45000);
    const refineThumbs = await exec(
      `return document.querySelectorAll('[data-active-crop]').length + document.querySelectorAll('[data-crop-thumb]').length;`,
    );
    check(
      "refine mode: overlay boxes rendered, no hide button, no idle thumbnails",
      found.hideBtn === false && refineThumbs === 0,
      `${JSON.stringify(found)} thumbs=${refineThumbs}`,
    );
  } catch (e) {
    check("refine mode: overlay boxes rendered, no hide button", false, String(e));
  }

  // 4b. Issue #104: hover spotlight on refine crop boxes. This drives the
  // saved-image stage; the live-preview stage mounts the same renderCropOverlay
  // spotlight and pointer handlers, and reaching it with refine boxes requires
  // an in-flight live generation (only exercised by the opt-in live flow).
  try {
    const capturePng = async (outPath) => {
      const shot = await send("capture_native_screenshot", { format: "png" });
      const dataUrl =
        typeof shot.data?.dataUrl === "string"
          ? shot.data.dataUrl
          : typeof shot.data === "string"
            ? shot.data
            : "";
      const b64 = dataUrl.includes(",") ? dataUrl.split(",").slice(1).join(",") : dataUrl;
      if (shot.success && b64.length > 1000) {
        writeFileSync(outPath, Buffer.from(b64, "base64"));
        return true;
      }
      return false;
    };
    const readOverlayInfo = () =>
      exec(`(() => {
        const first = document.querySelector('[data-crop-box]');
        if (!first) return null;
        const stage = first.parentElement;
        const sr = stage.getBoundingClientRect();
        const mainImg = stage.querySelector('img.cursor-zoom-in') ?? stage.querySelector('img');
        return {
          stage: { left: sr.left, top: sr.top, width: sr.width, height: sr.height, right: sr.right, bottom: sr.bottom },
          img: mainImg ? { naturalWidth: mainImg.naturalWidth, naturalHeight: mainImg.naturalHeight, src: mainImg.src } : null,
          boxes: [...stage.querySelectorAll('[data-crop-box]')].map(el => {
            const r = el.getBoundingClientRect();
            return { kind: el.getAttribute('data-crop-box'), left: r.left, top: r.top, width: r.width, height: r.height };
          }),
        };
      })()`);
    const dispatchStagePointer = (type, x, y) =>
      exec(`(() => {
        const stage = document.querySelector('[data-crop-box]')?.parentElement;
        if (!stage) return false;
        stage.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
          bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1,
          clientX: ${Number(x)}, clientY: ${Number(y)},
        }));
        return true;
      })()`);
    const dispatchStagePointerOut = () =>
      exec(`(() => {
        const stage = document.querySelector('[data-crop-box]')?.parentElement;
        if (!stage) return false;
        stage.dispatchEvent(new PointerEvent('pointerout', {
          bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1,
          clientX: 0, clientY: 0, relatedTarget: document.body,
        }));
        return true;
      })()`);
    const readSpotlight = () =>
      exec(`(() => {
        const spots = [...document.querySelectorAll('[data-crop-spotlight]')];
        const boxes = [...document.querySelectorAll('[data-crop-box]')].map(el => {
          const r = el.getBoundingClientRect();
          return { kind: el.getAttribute('data-crop-box'), left: r.left, top: r.top, width: r.width, height: r.height, shadow: el.style.boxShadow || '', bright: el.className.includes('brightness-125') };
        });
        const buttonCount = document.querySelectorAll('button').length;
        if (spots.length === 0) return { count: 0, boxes, buttonCount };
        const s = spots[0];
        const sr = s.getBoundingClientRect();
        const dim = s.querySelector(':scope > div.bg-black');
        const maskEl = [...s.querySelectorAll('div')].find(d => ((d.style.webkitMaskImage || d.style.maskImage || '').includes('data:image/png')));
        const maskedImg = maskEl?.querySelector('img');
        const gradients = [...s.querySelectorAll('div')]
          .filter(d => (d.style.background || '').includes('linear-gradient'))
          .map(d => {
            const r = d.getBoundingClientRect();
            return { width: r.width, height: r.height, background: d.style.background };
          });
        const mr = maskEl?.getBoundingClientRect();
        return {
          count: spots.length,
          kind: s.getAttribute('data-crop-spotlight'),
          mode: s.getAttribute('data-crop-spotlight-mode'),
          rect: { left: sr.left, top: sr.top, width: sr.width, height: sr.height },
          opacity: dim ? getComputedStyle(dim).opacity : null,
          hasMask: !!maskEl,
          maskRect: mr ? { left: mr.left, top: mr.top, width: mr.width, height: mr.height } : null,
          maskSize: maskEl ? (maskEl.style.maskSize || maskEl.style.webkitMaskSize || '') : '',
          maskedSrc: maskedImg?.src ?? null,
          maskedPointerEvents: maskedImg ? getComputedStyle(maskedImg).pointerEvents : null,
          gradientCount: gradients.length,
          gradients,
          spotlightText: s.innerText.trim(),
          boxes,
          buttonCount,
        };
      })()`);
    const waitSpotlight = async (label, timeout = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const st = await readSpotlight();
        if (st && st.count === 1) return st;
        await sleep(150);
      }
      throw new Error(`timeout waiting for ${label}`);
    };
    const waitNoSpotlight = async (label, timeout = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const st = await readSpotlight();
        if (st && st.count === 0) return st;
        await sleep(120);
      }
      throw new Error(`timeout waiting for ${label}`);
    };
    const findBoxPoint = (boxes, idx) => {
      const b = boxes[idx];
      const fractions = [
        [0.5, 0.5],
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
        [0.5, 0.25],
        [0.5, 0.75],
        [0.25, 0.5],
        [0.75, 0.5],
      ];
      for (const [fx, fy] of fractions) {
        const x = b.left + b.width * fx;
        const y = b.top + b.height * fy;
        const under = boxes.some(
          (o, j) =>
            j > idx &&
            x >= o.left &&
            x <= o.left + o.width &&
            y >= o.top &&
            y <= o.top + o.height,
        );
        if (!under) return { x, y };
      }
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    };
    const topBoxAt = (boxes, x, y) => {
      for (let i = boxes.length - 1; i >= 0; i--) {
        const b = boxes[i];
        if (
          x >= b.left &&
          x <= b.left + b.width &&
          y >= b.top &&
          y <= b.top + b.height
        ) {
          return i;
        }
      }
      return -1;
    };
    const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
    const exactImageRect = (info) => {
      const aspect = info.img.naturalWidth / info.img.naturalHeight;
      const dispW = Math.min(info.stage.width, info.stage.height * aspect);
      const dispH = dispW / aspect;
      return {
        left: info.stage.left + (info.stage.width - dispW) / 2,
        top: info.stage.top + (info.stage.height - dispH) / 2,
        width: dispW,
        height: dispH,
      };
    };
    const setModelValue = (model) =>
      exec(`(() => {
        const s = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === ${JSON.stringify(model)}));
        if (!s) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(s, ${JSON.stringify(model)});
        s.dispatchEvent(new Event('change', { bubbles: true }));
        return s.value === ${JSON.stringify(model)};
      })()`);

    const info = await poll("crop boxes geometry", readOverlayInfo, 10000);
    const kinds = info.boxes.map((b) => b.kind);
    const hoverKinds = ["face", "hand"].filter((kind) => kinds.includes(kind));
    check(
      "refine overlay exposes at least one crop box for hover tests",
      hoverKinds.length >= 1,
      JSON.stringify(kinds),
    );
    const imageRect = exactImageRect(info);
    const baseButtons = (await readSpotlight()).buttonCount;
    let previousKind = null;
    let firstMaskPoint = null;
    for (const kind of hoverKinds) {
      const idx = info.boxes.findIndex((b) => b.kind === kind);
      const pt = findBoxPoint(info.boxes, idx);
      const expectedIdx = topBoxAt(info.boxes, pt.x, pt.y);
      const expectedKind = info.boxes[expectedIdx].kind;
      await dispatchStagePointer("pointermove", pt.x, pt.y);
      const st = await waitSpotlight(`spotlight on ${kind} box`);
      check(
        `hover ${kind} box shows mask spotlight (kind=${expectedKind})`,
        st.kind === expectedKind &&
          st.mode === "mask" &&
          st.opacity === "0.7" &&
          st.hasMask &&
          st.maskedSrc === info.img.src &&
          st.maskedPointerEvents === "none",
        JSON.stringify({
          kind: st.kind,
          mode: st.mode,
          opacity: st.opacity,
          hasMask: st.hasMask,
          srcMatch: st.maskedSrc === info.img.src,
          pe: st.maskedPointerEvents,
        }),
      );
      check(
        `hover ${kind} spotlight is clipped to the object-contain image rect`,
        near(st.rect.left, imageRect.left) &&
          near(st.rect.top, imageRect.top) &&
          near(st.rect.width, imageRect.width) &&
          near(st.rect.height, imageRect.height),
        JSON.stringify({ spot: st.rect, imageRect }),
      );
      const expBox = st.boxes[expectedIdx];
      check(
        `hover ${kind} mask aligns with its crop box`,
        !!st.maskRect &&
          st.maskSize === "100% 100%" &&
          near(st.maskRect.left, expBox.left) &&
          near(st.maskRect.top, expBox.top) &&
          near(st.maskRect.width, expBox.width) &&
          near(st.maskRect.height, expBox.height),
        JSON.stringify({ maskRect: st.maskRect, maskSize: st.maskSize, box: expBox }),
      );
      check(
        `hover ${kind} highlights only the hovered box`,
        st.boxes.every((b, i) =>
          i === expectedIdx
            ? b.shadow.length > 0 && b.bright
            : b.shadow.length === 0 && !b.bright,
        ),
        JSON.stringify(st.boxes),
      );
      check(
        `hover ${kind} adds no controls or text`,
        st.buttonCount === baseButtons && st.spotlightText === "",
        `buttons ${baseButtons}->${st.buttonCount} text=${JSON.stringify(st.spotlightText)}`,
      );
      const shotPath = shotOut.replace(/\.png$/i, `-${kind}.png`);
      const shotOk = await capturePng(shotPath);
      check(`mask hover ${kind} screenshot captured`, shotOk, shotPath);
      if (previousKind !== null) {
        check(
          "moving between boxes switches the spotlight in place",
          st.kind === expectedKind && st.count === 1,
          JSON.stringify({ previousKind, kind: st.kind, expectedKind }),
        );
      }
      if (!firstMaskPoint) {
        firstMaskPoint = { ...pt, expectedIdx, expectedKind };
      }
      previousKind = expectedKind;
    }
    if (!firstMaskPoint) {
      throw new Error("no crop box available for hover spotlight checks");
    }

    // Empty space inside the stage clears the spotlight; moving off the
    // boxes does not keep any selection behind.
    const emptyPt = (() => {
      const candidates = [
        [info.stage.left + 3, info.stage.top + 3],
        [info.stage.right - 3, info.stage.top + 5],
        [info.stage.left + 3, info.stage.bottom - 5],
        [info.stage.right - 3, info.stage.bottom - 5],
        [info.stage.left + info.stage.width / 2, info.stage.top + 3],
        [info.stage.left + info.stage.width / 2, info.stage.bottom - 5],
      ];
      return (
        candidates.find(([x, y]) =>
          info.boxes.every(
            (b) => !(x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height),
          ),
        ) ?? candidates[0]
      );
    })();
    await dispatchStagePointer("pointermove", emptyPt[0], emptyPt[1]);
    const emptyState = await waitNoSpotlight("spotlight off boxes");
    check(
      "spotlight clears when the pointer moves off the crop boxes",
      emptyState.count === 0,
      JSON.stringify(emptyPt),
    );

    // Pointer leave clears; pointer events are not intercepted (clicking the
    // box area opens the lightbox); re-detect and image switch clear too.
    await dispatchStagePointer("pointermove", firstMaskPoint.x, firstMaskPoint.y);
    await waitSpotlight("spotlight before leave");
    await dispatchStagePointerOut();
    const leaveState = await waitNoSpotlight("spotlight after leave");
    check("spotlight clears when the pointer leaves the stage", leaveState.count === 0);

    await dispatchStagePointer("pointermove", firstMaskPoint.x, firstMaskPoint.y);
    await waitSpotlight("spotlight before click");
    const hit = await exec(`(() => {
      const el = document.elementFromPoint(${firstMaskPoint.x}, ${firstMaskPoint.y});
      return {
        isMain: el === document.querySelector('img.cursor-zoom-in'),
        tag: el?.tagName ?? null,
        cls: typeof el?.className === 'string' ? el.className.slice(0, 80) : '',
      };
    })()`);
    check("crop box + spotlight do not intercept pointer events", hit.isMain === true, JSON.stringify(hit));
    await exec(`(() => {
      const el = document.elementFromPoint(${firstMaskPoint.x}, ${firstMaskPoint.y});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    const lightboxOpen = await poll(
      "lightbox opened from crop box",
      `return !!document.querySelector('.fixed.inset-0.z-50');`,
      5000,
    )
      .then(() => true)
      .catch(() => false);
    check("clicking a crop box area still opens the lightbox", lightboxOpen === true);
    if (lightboxOpen) {
      await exec(`(() => {
        const overlay = document.querySelector('.fixed.inset-0.z-50');
        const btn = overlay && overlay.querySelector('button[aria-label="Close"], button[aria-label="關閉"], button[aria-label="閉じる"]');
        if (btn) btn.click(); else overlay?.click();
        return true;
      })()`);
      await poll("lightbox closed", `return !document.querySelector('.fixed.inset-0.z-50');`, 5000).catch(() => {});
    }

    await dispatchStagePointer("pointermove", firstMaskPoint.x, firstMaskPoint.y);
    await waitSpotlight("spotlight before re-detect");
    await clickByText("預覽裁切範圍");
    const redetectImmediate = await readSpotlight();
    check(
      "spotlight clears immediately when re-detection starts",
      redetectImmediate.count === 0,
      `count=${redetectImmediate.count}`,
    );
    const redetectCleared = await waitNoSpotlight("spotlight cleared on re-detect", 15000);
    check(
      "spotlight clears when the crop list is re-detected",
      redetectCleared.count === 0,
      `count=${redetectCleared.count}`,
    );
    await poll("refine overlay after re-detect", overlayState, 30000);
    await poll("re-detection finished", previewEnabled, 30000);

    await dispatchStagePointer("pointermove", firstMaskPoint.x, firstMaskPoint.y);
    await waitSpotlight("spotlight before image switch");
    const otherSelected = await exec(`(() => {
      const stem = ${JSON.stringify(fixtureStem)};
      const imgs = [...document.querySelectorAll('img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.width >= 40 && r.height >= 40 && r.top > window.innerHeight * 0.75 && r.bottom <= window.innerHeight + 4;
      });
      const target = imgs.find(img => !(img.alt || '').includes(stem) && img.closest('button')?.getAttribute('aria-pressed') !== 'true');
      if (!target) return false;
      (target.closest('button') ?? target).click();
      return true;
    })()`);
    if (otherSelected) {
      await waitNoSpotlight("spotlight cleared on image switch", 10000);
      check("switching images clears the spotlight", true);
      await poll("fixture image reselected", selectTestImage, 30000);
      await sleep(800);
      await poll("preview button enabled after reselect", previewEnabled, 30000);
      await clickByText("預覽裁切範圍");
    } else {
      check("switching images clears the spotlight", false, "no other gallery image to switch to");
    }
    await poll("refine overlay restored", overlayState, 30000);

    // Bbox-only detector fallback (YOLOv8): no maskPng, soft four-edge fade
    // around the detected box, matching the HUD thumbnail geometry.
    const faceSet = await setModelValue("face_yolov8n.onnx");
    await sleep(150);
    const handSet = await setModelValue("hand_yolov8n.onnx");
    await sleep(500);
    check("bbox fallback: detector models selected", faceSet && handSet, JSON.stringify({ faceSet, handSet }));
    await poll("preview enabled with bbox models", previewEnabled, 30000);
    await clickByText("預覽裁切範圍");
    const bboxOverlay = await poll("bbox overlay", overlayState, 30000);
    check("bbox fallback: overlay rendered with detector models", bboxOverlay.boxes >= 1, JSON.stringify(bboxOverlay));

    // Mirror buildRefineDetailerOpts: detector settings come from the active
    // item's metadata (falling back to the UI defaults), with the bbox model
    // selected above.
    const bboxDefaults = {
      faceFix: {
        enabled: true,
        confidence: 0.35,
        denoisingStrength: 0.38,
        steps: 16,
        padding: 1.55,
        cropSize: 768,
        maxDetections: 3,
        promptOverride: "",
      },
      handFix: {
        enabled: true,
        confidence: 0.3,
        denoisingStrength: 0.42,
        steps: 18,
        padding: 1.75,
        cropSize: 768,
        maxDetections: 4,
        promptOverride: "",
      },
    };
    await exec(`window.__e2eGallery = undefined;
      window.__TAURI_INTERNALS__.invoke('list_gallery').then(v => { window.__e2eGallery = v; }).catch(() => { window.__e2eGallery = []; });
      return true;`);
    const galleryItems = await poll("gallery items for fixture metadata", `return window.__e2eGallery ?? null;`, 30000);
    const normalizedFixture = resolve(fixture).replaceAll("\\", "/").toLowerCase();
    const fixtureItem = (Array.isArray(galleryItems) ? galleryItems : []).find(
      (g) => resolve(String(g.filePath || ".")).replaceAll("\\", "/").toLowerCase() === normalizedFixture,
    );
    const metaFaceFix = fixtureItem?.meta?.faceFix ?? {};
    const metaHandFix = fixtureItem?.meta?.handFix ?? {};
    const bboxReq = {
      filePath: fixture,
      faceFix: {
        ...bboxDefaults.faceFix,
        ...metaFaceFix,
        enabled: true,
        model: "face_yolov8n.onnx",
        promptOverride: "",
      },
      handFix: {
        ...bboxDefaults.handFix,
        ...metaHandFix,
        enabled: true,
        model: "hand_yolov8n.onnx",
        promptOverride: "",
      },
    };
    await exec(`window.__e2eBBox = undefined;
      window.__TAURI_INTERNALS__.invoke('detect_detailer_crops_cmd', { req: ${JSON.stringify(bboxReq)} })
        .then(v => { window.__e2eBBox = v; })
        .catch(e => { window.__e2eBBox = { error: String(e) }; });
      return true;`);
    const bboxBackend = await poll("bbox backend result", `return window.__e2eBBox ?? null;`, 45000);
    check(
      "bbox fallback: detector crops have no maskPng",
      Array.isArray(bboxBackend?.crops) &&
        bboxBackend.crops.length >= 1 &&
        bboxBackend.crops.every((c) => !c.maskPng),
      JSON.stringify((bboxBackend?.crops ?? []).map((c) => ({ kind: c.kind, boxW: c.boxW, mask: c.maskPng ? 1 : 0 }))),
    );

    const bboxInfo = await poll("bbox overlay geometry", readOverlayInfo, 10000);
    const bboxIdx = bboxInfo.boxes.findIndex((b) => b.kind === "face");
    const bIdx = bboxIdx >= 0 ? bboxIdx : 0;
    const bpt = findBoxPoint(bboxInfo.boxes, bIdx);
    const bExpectedIdx = topBoxAt(bboxInfo.boxes, bpt.x, bpt.y);
    const bExpectedKind = bboxInfo.boxes[bExpectedIdx].kind;
    await dispatchStagePointer("pointermove", bpt.x, bpt.y);
    const bst = await waitSpotlight("bbox spotlight");
    check(
      "bbox fallback: hover shows bbox spotlight without a mask",
      bst.kind === bExpectedKind &&
        bst.mode === "bbox" &&
        !bst.hasMask &&
        bst.gradientCount === 4,
      JSON.stringify({ kind: bst.kind, mode: bst.mode, hasMask: bst.hasMask, gradients: bst.gradientCount }),
    );
    const bImageRect = exactImageRect(bboxInfo);
    check(
      "bbox fallback: spotlight covers the displayed image rect",
      near(bst.rect.left, bImageRect.left) &&
        near(bst.rect.top, bImageRect.top) &&
        near(bst.rect.width, bImageRect.width) &&
        near(bst.rect.height, bImageRect.height),
      JSON.stringify({ spot: bst.rect, imageRect: bImageRect }),
    );
    check(
      "bbox fallback: gradients form a soft four-edge falloff",
      bst.gradients.every((g) => g.background.includes("linear-gradient") && (g.width > 0 || g.height > 0)),
      JSON.stringify(bst.gradients.map((g) => ({ w: Math.round(g.width), h: Math.round(g.height) }))),
    );
    const bboxCrop =
      (bboxBackend?.crops ?? []).find((c) => c.kind === bExpectedKind) ?? bboxBackend?.crops?.[0];
    if (bboxCrop) {
      const expBox = bst.boxes[bExpectedIdx];
      const scaleX = expBox.width / bboxCrop.size;
      const scaleY = expBox.height / bboxCrop.size;
      const bx = Math.max(0, Math.min(expBox.width, (bboxCrop.boxX - bboxCrop.x) * scaleX));
      const by = Math.max(0, Math.min(expBox.height, (bboxCrop.boxY - bboxCrop.y) * scaleY));
      const br = Math.max(0, Math.min(expBox.width, (bboxCrop.boxX + bboxCrop.boxW - bboxCrop.x) * scaleX));
      const bb = Math.max(0, Math.min(expBox.height, (bboxCrop.boxY + bboxCrop.boxH - bboxCrop.y) * scaleY));
      const [top, bottom, left, right] = bst.gradients;
      check(
        "bbox fallback: falloff strips match the detector box geometry",
        !!top &&
          !!bottom &&
          !!left &&
          !!right &&
          near(top.height, by) &&
          near(bottom.height, expBox.height - bb) &&
          near(left.width, bx) &&
          near(right.width, expBox.width - br),
        JSON.stringify({
          expected: { top: by, bottom: expBox.height - bb, left: bx, right: expBox.width - br },
          actual: [top?.height, bottom?.height, left?.width, right?.width],
        }),
      );
    }
    const bboxShotPath = shotOut.replace(/\.png$/i, "-bbox.png");
    const bboxShotOk = await capturePng(bboxShotPath);
    check("bbox hover screenshot captured", bboxShotOk, bboxShotPath);

    const faceRestored = await setModelValue("face_seg_y11n.onnx");
    await sleep(150);
    const handRestored = await setModelValue("hand_seg_y26m.onnx");
    await sleep(500);
    check("detailer models restored to seg defaults", faceRestored && handRestored, JSON.stringify({ faceRestored, handRestored }));
    await poll("preview enabled after model restore", previewEnabled, 30000);
    await clickByText("預覽裁切範圍");
    await poll("mask overlay restored", overlayState, 30000);
  } catch (e) {
    check("hover spotlight e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
  }

  // 5. Screenshot evidence via the bridge. In live mode keep the generating
  // preview screenshot as the main output and save this one alongside it.
  const finalShotOut =
    process.env.SNGTOO_E2E_LIVE_GENERATE === "1"
      ? shotOut.replace(/\.png$/i, "") + "-refine.png"
      : shotOut;
  const shot = await send("capture_native_screenshot", { format: "png" });
  const dataUrl =
    typeof shot.data?.dataUrl === "string"
      ? shot.data.dataUrl
      : typeof shot.data === "string"
        ? shot.data
        : "";
  const b64 = dataUrl.includes(",") ? dataUrl.split(",").slice(1).join(",") : dataUrl;
  if (shot.success && b64.length > 1000) {
    writeFileSync(finalShotOut, Buffer.from(b64, "base64"));
    check("screenshot captured", true, finalShotOut);
  } else {
    check("screenshot captured", false, JSON.stringify(shot).slice(0, 300));
  }
} catch (e) {
  check("e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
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
