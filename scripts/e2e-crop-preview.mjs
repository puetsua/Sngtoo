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
  const clickTab = async (text) => {
    await clickByText(text);
    await sleep(500);
  };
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
  await selectRecentImage();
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

  // 4. Refine mode flow.
  await clickTab("精修");
  const refinePromptTab = await exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '提示詞' && x.className.includes('py-1.5'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(400);
  const refinePromptShown = await exec(`return !!document.querySelector('textarea')`);
  const backToRefine = await exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '精修' && x.className.includes('py-1.5'));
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
  await ensureFaceChecked();
  await poll("recent refine image selected", selectRecentImage, 30000).catch(() => {});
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
