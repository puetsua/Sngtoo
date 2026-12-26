// E2E verification for the embedded MCP server's tool list and workspace
// tools (get_workspace_state / set_prompt / set_loras /
// set_generation_params) plus non-workspace status/gallery tools (#125/#126,
// #129), through the Tauri MCP bridge and real HTTP JSON-RPC.
//
// Isolated fixture: temp folder with sngtoo.json (mcpEnabled=true on a test
// port, mcpPort), a LoRA fixture, outputs image and placeholder engine (so
// engine-dependent tools report "not ready" without a GPU). No engine needed.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); a `tauri dev` build also needs vite on :1420
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture config sets language zh-TW)
//   - SNGTOO_E2E_MCP_PORT (optional) overrides the test MCP port (default 17871)
// Usage: node scripts/e2e-mcp-workspace.mjs [screenshotOut]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  TINY_PNG, artifactPath, createFixtureDir, finish, launchApp, sleep, waitForAppReady, writeFixtureConfig,
  writeLoraFixture,
} from "./e2e-harness.mjs";

const mcpPort = Number(process.env.SNGTOO_E2E_MCP_PORT ?? 17871);
const fixture = createFixtureDir("mcp-workspace");
const modelsDir = join(fixture, "models");
const lorasDir = join(modelsDir, "loras");
const outputsDir = join(fixture, "outputs");
mkdirSync(outputsDir, { recursive: true });
writeFileSync(join(outputsDir, "sample.png"), TINY_PNG);
const heroRel = "Anima/hero_anima.safetensors";
writeLoraFixture(join(lorasDir, heroRel), {
  ss_trigger_words: "hero_style, shining armor",
  ss_output_name: "Hero Style",
  ss_base_model_version: "anima",
});
const cfg = writeFixtureConfig(fixture, {
  modelDirs: [modelsDir],
  mcpEnabled: true,
  mcpPort,
  civitaiEnabled: false,
});
const shotOut = process.argv[2] ?? artifactPath("e2e-mcp-workspace.png");
const app = await launchApp({ label: "mcp-workspace", cwd: fixture, cleanupDir: fixture });
void cfg;

let rpcId = 0;
const endpoint = `http://127.0.0.1:${mcpPort}/mcp`;
const rpc = async (method, params = {}) => {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, json, text };
};
const callRaw = (name, args = {}) => rpc("tools/call", { name, arguments: args });
const parseTool = (resp) => {
  const result = resp.json?.result;
  if (!result) return { error: resp.json?.error?.message ?? `HTTP ${resp.status} ${resp.text.slice(0, 120)}` };
  const text = result.content?.[0]?.text ?? "";
  if (result.isError) return { error: text };
  try { return { data: JSON.parse(text) }; } catch { return { error: `non-JSON tool result: ${text.slice(0, 120)}` }; }
};
const callTool = async (name, args = {}) => parseTool(await callRaw(name, args));

try {
  await waitForAppReady(app);

  // 1. Web app boots; wait for embedded MCP HTTP server to accept initialize.
  let init = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 12000 && !init) {
    try {
      const r = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "sngtoo-e2e", version: "1.0" } });
      if (r.status === 200 && r.json?.result?.serverInfo) init = r.json.result;
    } catch { /* server not up yet */ }
    if (!init) await sleep(300);
  }
  app.check(
    "embedded MCP server answers initialize on the test port",
    init?.serverInfo?.name === "sngtoo" && typeof init?.serverInfo?.version === "string" && init?.capabilities?.tools !== undefined,
    JSON.stringify(init?.serverInfo ?? null),
  );

  // 2. tools/list exposes the 9 tools including the 4 workspace tools.
  const list = await rpc("tools/list");
  const tools = list.json?.result?.tools ?? [];
  const names = tools.map((t) => t.name);
  const expected = ["list_models", "generate_image", "refine_image", "list_gallery", "get_engine_status", "get_workspace_state", "set_prompt", "set_loras", "set_generation_params"];
  app.check(
    "tools/list exposes all 9 tools including the 4 workspace tools",
    expected.every((n) => names.includes(n)) && names.length === expected.length,
    JSON.stringify(names),
  );
  app.check(
    "workspace tools include input schemas",
    ["get_workspace_state", "set_prompt", "set_loras", "set_generation_params"].every((n) => tools.find((t) => t.name === n)?.inputSchema?.type === "object"),
    JSON.stringify(tools.filter((t) => t.name.startsWith("get_workspace") || t.name.startsWith("set_")).map((t) => ({ name: t.name, hasSchema: !!t.inputSchema }))),
  );

  // 3. UI: Settings → MCP tab reflects the fixture config.
  await app.openSettings("MCP");
  const settingsInfo = await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.trim() === '設定'));
    const sw = dlg?.querySelector('button[role=switch]');
    return {
      text: dlg?.innerText ?? '',
      switchLabel: sw?.getAttribute('aria-label') ?? null,
      checked: sw?.getAttribute('aria-checked') ?? null,
      url: [...(dlg?.querySelectorAll('div') ?? [])].map(d => d.textContent.trim()).find(t => t.startsWith('http://127.0.0.1:')),
    };
  })()`);
  app.check(
    "Settings → MCP shows the enabled server, configured port and URL",
    settingsInfo.checked === "true" &&
      settingsInfo.text.includes("MCP 伺服器") &&
      settingsInfo.url === `http://127.0.0.1:${mcpPort}/mcp`,
    JSON.stringify({ checked: settingsInfo.checked, url: settingsInfo.url }),
  );
  await app.clickDialogButton("取消");
  await app.poll("settings closed", `return ![...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.trim() === '設定');`, 5000);

  // 4. MCP modal shows listening state, snippet and all 9 exposed tools.
  await app.exec(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('title') ?? '').includes('MCP') || ['MCP', 'AI'].includes(x.textContent.trim()));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await app.poll("MCP modal opens", `return [...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.includes('MCP'));`, 8000);
  const modal = await app.poll(
    "MCP modal loaded info",
    `(() => {
      const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.includes('MCP')));
      if (!dlg) return null;
      const text = dlg.innerText;
      const expected = ${JSON.stringify(expected)};
      return text.includes(expected[0]) && expected.every((n) => text.includes(n)) ? {
        text,
        hasUrl: text.includes(${JSON.stringify(endpoint)}),
        hasSnippet: text.includes('"mcpServers"') && text.includes('sngtoo'),
        toolChips: [...dlg.querySelectorAll('span.font-mono')].map(s => s.textContent.trim()).filter(t => expected.includes(t)),
        listening: text.includes('監聽') || dlg.querySelector('[role=alert]') === null && text.includes('MCP'),
      } : null;
    })()`,
    8000,
  );
  app.check(
    "MCP modal shows listening status, URL, config snippet and exposed tools",
    modal.hasUrl && modal.hasSnippet && modal.listening &&
      expected.every((n) => modal.toolChips.includes(n)),
    JSON.stringify({ hasUrl: modal.hasUrl, hasSnippet: modal.hasSnippet, listening: modal.listening, toolChips: modal.toolChips }),
  );
  const shotOk = await app.captureScreenshot(shotOut);
  app.check("MCP modal screenshot captured", shotOk, shotOut);
  await app.exec(`(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('h2')].some(h => h.textContent.includes('MCP')));
    const close = dlg?.querySelector('button[aria-label]');
    if (!close) return false; close.click(); return true;
  })()`);
  await app.poll("MCP modal closed", `return ![...document.querySelectorAll('[role=dialog] h2')].some(h => h.textContent.includes('MCP'));`, 5000);

  // 5. Workspace read: new untitled document defaults.
  const initial = await callTool("get_workspace_state");
  app.check(
    "get_workspace_state returns the open untitled workspace defaults",
    !initial.error &&
      typeof initial.data?.activeTab?.id === "string" &&
      initial.data?.mode === "create" &&
      initial.data?.prompt?.positive === "" &&
      initial.data?.loras?.length === 0 &&
      initial.data?.parameters?.width === 832 &&
      initial.data?.parameters?.height === 1216,
    JSON.stringify(initial.error ?? { tab: initial.data?.activeTab, mode: initial.data?.mode, params: { w: initial.data?.parameters?.width, h: initial.data?.parameters?.height } }),
  );

  // 6. set_prompt: whole-prompt text, layers, validation, and UI reflection.
  const setPrompt = await callTool("set_prompt", { positive: "mcp positive prompt, 1girl", negative: "lowres, bad anatomy" });
  app.check(
    "set_prompt updates positive/negative and marks the tab dirty",
    !setPrompt.error &&
      setPrompt.data.prompt.positive === "mcp positive prompt, 1girl" &&
      setPrompt.data.prompt.negative === "lowres, bad anatomy" &&
      setPrompt.data.prompt.positiveLayers.length === 1 &&
      setPrompt.data.prompt.negativeLayers.length === 1 &&
      setPrompt.data.activeTab.dirty === true,
    JSON.stringify(setPrompt.error ?? setPrompt.data?.prompt),
  );
  const uiPrompt = await app.poll(
    "prompt textareas reflect set_prompt",
    `(() => {
      const pos = [...document.querySelectorAll('textarea')].find(t => t.getAttribute('aria-label') === '提示詞');
      const text = document.body.innerText;
      return pos?.value === 'mcp positive prompt, 1girl' && text.includes('lowres, bad anatomy')
        ? { pos: pos.value, negVisible: true } : null;
    })()`,
    5000,
  );
  app.check("set_prompt updates the workspace prompt textareas live", uiPrompt != null, JSON.stringify(uiPrompt));

  const layers = await callTool("set_prompt", {
    positive_layers: [
      { name: "Layer A", content: "red hair" },
      { name: "Layer B", content: "blue eyes", enabled: false },
      { name: "Layer C", content: "night sky" },
    ],
    layer_joiner: "comma",
  });
  app.check(
    "set_prompt accepts explicit layers with enabled flags and joiner",
    !layers.error &&
      layers.data.prompt.positiveLayers.length === 3 &&
      layers.data.prompt.positiveLayers[1].content === "blue eyes" &&
      layers.data.prompt.positiveLayers[1].enabled === false &&
      layers.data.prompt.layerJoiner === "comma" &&
      layers.data.prompt.effectivePositive.includes("red hair") &&
      layers.data.prompt.effectivePositive.includes("night sky") &&
      !layers.data.prompt.effectivePositive.includes("blue eyes"),
    JSON.stringify(layers.error ?? { layers: layers.data?.prompt.positiveLayers, effective: layers.data?.prompt.effectivePositive }),
  );
  await sleep(300);
  const layersUi = await app.poll(
    "prompt layers reflected in UI",
    `(() => {
      const ta = document.querySelector('textarea[aria-label="Layer A"]');
      const text = document.body.innerText;
      return ta && ta.value === 'red hair' && text.includes('Layer B') && text.includes('Layer C') && text.includes('blue eyes') && text.includes('night sky');
    })()`,
    5000,
  );
  app.check("set_prompt layers appear in the live prompt layers editor", layersUi === true, JSON.stringify(layersUi));
  const badPrompt = await callTool("set_prompt", { positive: "x", bogus_field: 1 });
  app.check(
    "set_prompt rejects unknown fields",
    typeof badPrompt.error === "string" && badPrompt.error.includes("Unknown set_prompt field"),
    JSON.stringify(badPrompt.error),
  );

  // 7. set_loras: replace, patch by name, errors, clear + UI reflection.
  const loras = await callTool("set_loras", { loras: [{ path: heroRel, multiplier: 0.65 }] });
  app.check(
    "set_loras replaces the workspace selection from the LoRA index",
    !loras.error &&
      loras.data.loras.length === 1 &&
      loras.data.loras[0].path === heroRel &&
      loras.data.loras[0].name === "Hero Style" &&
      loras.data.loras[0].multiplier === 0.65 &&
      loras.data.loras[0].enabled === true,
    JSON.stringify(loras.error ?? loras.data?.loras),
  );
  const loraUi = await app.poll(
    "set_loras reflected in sidebar",
    `(() => {
      const range = [...document.querySelectorAll('input[type=range]')].find(i => i.getAttribute('aria-label') === 'Hero Style');
      return range ? { value: range.value, text: document.body.innerText.includes('Hero Style') } : null;
    })()`,
    5000,
  );
  app.check("selected LoRA and weight appear in the workspace sidebar", loraUi.value === "0.65", JSON.stringify(loraUi));

  const patched = await callTool("set_loras", { updates: [{ name: "Hero Style", multiplier: 0.4, enabled: false }] });
  app.check(
    "set_loras patches a selected LoRA by name (multiplier + enabled)",
    !patched.error &&
      patched.data.loras[0].multiplier === 0.4 &&
      patched.data.loras[0].enabled === false,
    JSON.stringify(patched.error ?? patched.data?.loras),
  );
  await app.poll(
    "disabled LoRA reflected in sidebar",
    `(() => {
      const sw = [...document.querySelectorAll('button[role=switch]')].find(b => b.getAttribute('aria-label') === 'Hero Style');
      return sw?.getAttribute('aria-checked') === 'false';
    })()`,
    5000,
  );
  app.check("disabled LoRA state appears in the workspace sidebar", true);
  const badLora = await callTool("set_loras", { loras: [{ path: "NoSuchLora.safetensors" }] });
  app.check(
    "set_loras rejects unknown LoRA paths",
    typeof badLora.error === "string" && badLora.error.includes("Unknown LoRA 'NoSuchLora.safetensors'"),
    JSON.stringify(badLora.error),
  );
  const badLoraField = await callTool("set_loras", { loras: [{ path: heroRel, bogus: true }] });
  app.check(
    "set_loras rejects unknown entry fields",
    typeof badLoraField.error === "string" && badLoraField.error.includes("Unknown loras[0] field"),
    JSON.stringify(badLoraField.error),
  );
  const cleared = await callTool("set_loras", { loras: [] });
  app.check("set_loras with an empty list clears selected LoRAs", !cleared.error && cleared.data.loras.length === 0, JSON.stringify(cleared.error ?? cleared.data?.loras));
  const defaulted = await callTool("set_loras", { loras: [{ path: heroRel }] });
  app.check("new LoRA via set_loras defaults to multiplier 1 when omitted", !defaulted.error && defaulted.data.loras[0]?.multiplier === 1, JSON.stringify(defaulted.error ?? defaulted.data?.loras));
  await callTool("set_loras", { loras: [] });
  await app.poll("LoRA row removed from sidebar", `return ![...document.querySelectorAll('input[type=range]')].some(i => i.getAttribute('aria-label') === 'Hero Style');`, 5000);
  app.check("cleared LoRA row disappears from the workspace", true);

  // 8. set_generation_params: update all fields, validate errors, verify UI params tab.
  const params = await callTool("set_generation_params", {
    width: 640, height: 512, steps: 12, cfg_scale: 5.5, seed: 12345, batch_count: 2,
    preview_mode: "none", vae_tiling: true, circular_mode: "both", img2img_strength: 0.55,
  });
  const p = params.data?.parameters;
  app.check(
    "set_generation_params updates dimensions, sampling, preview, tiling, circular and img2img values",
    !params.error &&
      p.width === 640 && p.height === 512 && p.steps === 12 &&
      p.cfgScale === 5.5 && p.seed === 12345 && p.batchCount === 2 &&
      p.previewMode === "none" && p.vaeTiling === true && p.circularMode === "both" &&
      p.img2img.strength === 0.55,
    JSON.stringify(params.error ?? p),
  );
  await app.clickButton("參數");
  const paramUi = await app.poll(
    "params tab reflects MCP parameter updates",
    `(() => {
      const inp = (label) => [...document.querySelectorAll('input')].find(i => i.getAttribute('aria-label') === label);
      const w = inp('W')?.value, h = inp('H')?.value, seed = inp('種子碼（-1 為隨機）')?.value, batch = inp('張數')?.value;
      const prev = [...document.querySelectorAll('select')].find(s => s.getAttribute('aria-label') === '即時預覽')?.value;
      const vt = [...document.querySelectorAll('button[role=switch]')].find(b => b.getAttribute('aria-label') === 'VAE 分塊解碼（省顯存）')?.getAttribute('aria-checked');
      return { w, h, seed, batch, prev, vt };
    })()`,
    5000,
  );
  app.check(
    "Params tab controls show the MCP-updated width/height/seed/batch/preview/tiling",
    paramUi.w === "640" && paramUi.h === "512" && paramUi.seed === "12345" && paramUi.batch === "2" && paramUi.prev === "none" && paramUi.vt === "true",
    JSON.stringify(paramUi),
  );
  const badParam = await callTool("set_generation_params", { bogus: 1 });
  app.check("set_generation_params rejects unknown fields", typeof badParam.error === "string" && badParam.error.includes("Unknown set_generation_params field"), JSON.stringify(badParam.error));
  const badCfg = await callTool("set_generation_params", { cfg_scale: 0 });
  app.check("set_generation_params rejects cfg_scale 0", typeof badCfg.error === "string" && badCfg.error.includes("greater than 0"), JSON.stringify(badCfg.error));
  const badModel = await callTool("set_generation_params", { model: "NoSuchModel" });
  app.check("set_generation_params rejects unknown model selectors", typeof badModel.error === "string" && badModel.error.includes("not found"), JSON.stringify(badModel.error));

  // 9. Non-workspace tools in this offline fixture.
  const engineStatus = await callTool("get_engine_status");
  app.check(
    "get_engine_status reports offline engine state, MCP port and configured folders",
    !engineStatus.error &&
      engineStatus.data.available === false &&
      engineStatus.data.engineState === "error" &&
      engineStatus.data.mcpPort === mcpPort &&
      engineStatus.data.outputDir === outputsDir &&
      JSON.stringify(engineStatus.data.modelDirs) === JSON.stringify([modelsDir]),
    JSON.stringify(engineStatus.error ?? engineStatus.data),
  );
  const gallery = await callTool("list_gallery", { limit: 10 });
  app.check(
    "list_gallery returns the fixture output image",
    !gallery.error && gallery.data.count >= 1 && gallery.data.items.some((i) => i.fileName === "sample.png"),
    JSON.stringify(gallery.error ?? gallery.data?.items?.map((i) => i.fileName)),
  );
  const models = await callTool("list_models");
  app.check(
    "engine-dependent list_models reports engine not ready instead of crashing",
    typeof models.error === "string" && /engine is not ready/i.test(models.error),
    JSON.stringify(models.error),
  );

  // 10. Workspace tools require an open tab: closing the dirty tab yields an error.
  await app.exec(`document.querySelector('[role=tab] button')?.click(); return true;`);
  await app.poll("close dirty confirm appears", `return document.body.innerText.includes('要儲存變更嗎？');`, 5000);
  await app.clickDialogButton("不要儲存");
  await app.poll("back on welcome screen", `return document.body.innerText.includes('新增檔案') && !document.querySelector('[role=tab]');`, 8000);
  const noTab = await callTool("get_workspace_state");
  app.check(
    "workspace tools return a clear error when no document tab is open",
    typeof noTab.error === "string" && noTab.error.includes("No document tab is open"),
    JSON.stringify(noTab.error),
  );

  // 11. Open a new file and verify workspace tools work again.
  await app.clickButton("新增檔案", { exact: false });
  await app.poll("workspace reopened", `return !!document.querySelector('[role=tab]');`, 8000);
  const reopened = await callTool("get_workspace_state");
  app.check(
    "get_workspace_state works again after opening a new file",
    !reopened.error && reopened.data?.prompt?.positive === "" && reopened.data?.parameters?.width === 832,
    JSON.stringify(reopened.error ?? { prompt: reopened.data?.prompt?.positive }),
  );
} catch (e) {
  app.check("MCP workspace e2e completed without exception", false, String(e?.message ?? e).slice(0, 600));
}

finish(app, "mcp-workspace");
