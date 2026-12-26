// E2E verification for the LoRA Browser: opening from the sidebar, index
// scanning, search, library/base-model filters, grid/list toggle, trigger
// word copy buttons, seeded custom cover + reset, favorite toggle, and
// immediate LoRA selection toggling (no Done/Cancel) and closing via X. Driven through the Tauri MCP bridge.
//
// Isolated fixture: temp folder owns sngtoo.json, modelDirs/loras (header-only
// .safetensors fixtures with __metadata__), cover images and cache. No engine,
// GPU or real LoRA library is needed; civitaiEnabled=false keeps it offline.
//
// Prerequisites:
//   - debug app binary at src-tauri/target/debug/sngtoo.exe
//     (or set SNGTOO_E2E_APP); a `tauri dev` build also needs vite on :1420
//   - no other Sngtoo instance running (single-instance plugin)
//   - app UI language zh-TW (fixture config sets language zh-TW)
// Usage: node scripts/e2e-lora-browser.mjs [screenshotOut]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  TINY_PNG, artifactPath, createFixtureDir, finish, launchApp, waitForAppReady, writeFixtureConfig,
  writeLoraFixture,
} from "./e2e-harness.mjs";

const fixture = createFixtureDir("lora-browser");
const modelsDir = join(fixture, "models");
const lorasDir = join(modelsDir, "loras");
const coversDir = join(fixture, "covers");
mkdirSync(coversDir, { recursive: true });
const heroCover = join(coversDir, "hero-cover.png");
writeFileSync(heroCover, TINY_PNG);

writeLoraFixture(join(lorasDir, "Anima", "hero_anima.safetensors"), {
  ss_trigger_words: "hero_style, shining armor",
  ss_output_name: "Hero Style",
  ss_base_model_version: "anima",
});
writeLoraFixture(join(lorasDir, "IllustriousXL", "soft_light_ilxl.safetensors"), {
  ss_trigger_words: "soft_light",
  ss_base_model_version: "illustrious",
});
writeLoraFixture(join(lorasDir, "SDXL", "cinema_sdxl.safetensors"), {
  ss_trigger_words: "cinematic",
  "modelspec.architecture": "stable-diffusion-xl",
});

const cfg = writeFixtureConfig(fixture, {
  modelDirs: [modelsDir],
  civitaiEnabled: false,
  loraFavorites: ["Anima/hero_anima.safetensors"],
  loraRecent: [{ path: "SDXL/cinema_sdxl.safetensors", usedAt: 9999999999 }],
  loraCovers: { "Anima/hero_anima.safetensors": heroCover },
});
const shotOut = process.argv[2] ?? artifactPath("e2e-lora-browser.png");
const readConfig = () => JSON.parse(readFileSync(join(fixture, "sngtoo.json"), "utf8"));
const app = await launchApp({ label: "lora-browser", cwd: fixture, cleanupDir: fixture });

const dialogJs = `document.querySelector('[role=dialog][aria-label="LoRA 瀏覽器"]')`;
const cardNamesScript = `[...document.querySelectorAll('[role=dialog][aria-label="LoRA 瀏覽器"] button[aria-pressed][aria-label]')].map(b => b.getAttribute('aria-label'))`;
const clickCard = (name) => app.exec(`(() => {
  const b = [...document.querySelectorAll('[role=dialog][aria-label="LoRA 瀏覽器"] button[aria-pressed][aria-label]')]
    .find(x => x.getAttribute('aria-label') === ${JSON.stringify(name)});
  if (!b) return false;
  b.click();
  return true;
})()`);

try {
  await waitForAppReady(app);

  // 1. Open from the sidebar and wait for fixture index.
  await app.clickButton("瀏覽 LoRA 圖庫…", { exact: false });
  await app.poll("LoRA browser dialog", `return !!${dialogJs};`, 8000);
  await app.poll("3 fixture LoRA cards", `return (${cardNamesScript}).length === 3;`, 15000);
  const names = await app.exec(`return ${cardNamesScript};`);
  app.check(
    "LoRA browser lists the three fixture LoRAs",
    names.includes("hero_anima") && names.includes("soft_light_ilxl") && names.includes("cinema_sdxl"),
    JSON.stringify(names),
  );
  const initial = await app.exec(`(() => {
    const dlg = ${dialogJs};
    const cards = [...dlg.querySelectorAll('button[aria-pressed][aria-label]')];
    return {
      activeText: (dlg.querySelectorAll('aside')[1]?.innerText ?? ''),
      recentFirst: cards[0]?.getAttribute('aria-label'),
      hasGrid: !!dlg.querySelector('div.grid'),
      hasSearch: !!dlg.querySelector('input'),
    };
  })()`);
  app.check(
    "recent LoRA is first and active detail shows its thumbnail/name",
    initial.recentFirst === "cinema_sdxl" && initial.activeText.includes("cinema_sdxl") && initial.hasGrid && initial.hasSearch,
    JSON.stringify(initial),
  );

  // 2. Search by trigger word/folder; clear restores all.
  const searchAria = "搜尋名稱、資料夾或觸發詞…";
  await app.setControl({ ariaLabel: searchAria, value: "shining armor" });
  await app.poll("search result", `return (${cardNamesScript}).length === 1;`, 3000);
  app.check("search by trigger phrase finds hero_anima", JSON.stringify(await app.exec(`return ${cardNamesScript};`)) === JSON.stringify(["hero_anima"]), JSON.stringify(await app.exec(`return ${cardNamesScript};`)));
  await app.setControl({ ariaLabel: searchAria, value: "IllustriousXL/" });
  await app.poll("folder search result", `return (${cardNamesScript}).length === 1;`, 3000);
  app.check("search by folder finds soft_light_ilxl", JSON.stringify(await app.exec(`return ${cardNamesScript};`)) === JSON.stringify(["soft_light_ilxl"]), JSON.stringify(await app.exec(`return ${cardNamesScript};`)));
  await app.setControl({ ariaLabel: searchAria, value: "no-such-lora-xyz" });
  await app.poll("empty search state", `return ${dialogJs}?.innerText.includes('沒有符合條件的 LoRA');`, 3000);
  app.check("empty search shows the localized empty state", true);
  await app.setControl({ ariaLabel: searchAria, value: "" });
  await app.poll("search cleared", `return (${cardNamesScript}).length === 3;`, 3000);

  // 3. Library filters: favorites / recent / base model.
  const filter = (sectionIndex, label) =>
    app.exec(`(() => {
      const dlg = ${dialogJs};
      const group = dlg.querySelectorAll('aside')[0].children[${sectionIndex}];
      const b = [...group.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)}));
      if (!b) return false;
      b.click();
      return true;
    })()`);
  app.check("favorites filter is clickable", await filter(0, "★ 收藏"));
  await app.poll("favorites filter result", `return JSON.stringify(${cardNamesScript}) === JSON.stringify(["hero_anima"]);`, 3000);
  app.check("favorites filter keeps only the favorited LoRA", true);
  await filter(0, "全部");
  await app.poll("all reset", `return (${cardNamesScript}).length === 3;`, 3000);
  await filter(0, "◷ 最近使用");
  await app.poll("recent filter result", `return JSON.stringify(${cardNamesScript}) === JSON.stringify(["cinema_sdxl"]);`, 3000);
  app.check("recent filter keeps only recently used LoRA", true);
  await filter(0, "全部");
  await filter(1, "Anima");
  await app.poll("base model filter result", `return (${cardNamesScript}).length === 1;`, 3000);
  app.check("base model filter keeps Anima LoRA", JSON.stringify(await app.exec(`return ${cardNamesScript};`)) === JSON.stringify(["hero_anima"]), JSON.stringify(await app.exec(`return ${cardNamesScript};`)));
  await filter(1, "全部");
  await app.poll("base filter reset", `return (${cardNamesScript}).length === 3;`, 3000);

  // 4. Select hero_anima: detail shows metadata, triggers, custom-cover controls.
  await app.clickByAria("hero_anima");
  const hero = await app.poll(
    "hero_anima detail",
    `(() => {
      const dlg = ${dialogJs};
      const detail = dlg?.querySelectorAll('aside')[1];
      if (!detail) return null;
      const text = detail.innerText;
      const largeImg = detail.querySelector('img[alt="hero_anima"]');
      const reset = detail.querySelector('button[aria-label="重設預覽圖"]');
      const replaceBtn = [...detail.querySelectorAll('button')].find(b => b.textContent.includes('更換預覽圖') || b.textContent.includes('設定預覽圖'));
      const triggers = [...detail.querySelectorAll('button[aria-label^="複製觸發詞："]')].map(b => b.getAttribute('aria-label'));
      const copyAll = [...detail.querySelectorAll('button')].some(b => b.textContent.includes('複製全部觸發詞'));
      const card = dlg.querySelector('button[aria-pressed][aria-label="hero_anima"]');
      if (!largeImg || !largeImg.src.startsWith('data:image/jpeg;base64,') || !reset || !replaceBtn) return null;
      return {
        text, reset: true, replaceText: replaceBtn.textContent.trim(),
        triggers, copyAll,
        cardPressed: card?.getAttribute('aria-pressed'),
        bigThumb: largeImg.src.length > 100,
      };
    })()`,
    5000,
  );
  app.check(
    "selecting hero_anima shows base model, custom cover image and replace/reset controls",
    hero.text.includes("Anima") &&
      hero.cardPressed === "true" &&
      hero.triggers.includes("複製觸發詞：hero_style") &&
      hero.triggers.includes("複製觸發詞：shining armor") &&
      hero.copyAll &&
      hero.replaceText.includes("更換預覽圖") &&
      hero.bigThumb,
    JSON.stringify({ ...hero, text: hero.text.slice(0, 200) }),
  );

  // 5. Custom cover reset clears the config cover and reverts to "Set preview image".
  await app.clickByAria("重設預覽圖");
  await app.poll(
    "cover reset feedback and detail fallback",
    `(() => {
      const dlg = ${dialogJs};
      const detail = dlg?.querySelectorAll('aside')[1];
      if (!detail) return false;
      const setBtn = [...detail.querySelectorAll('button')].find(b => b.textContent.trim().includes('設定預覽圖'));
      const hasReset = !!detail.querySelector('button[aria-label="重設預覽圖"]');
      const hasCoverImg = !!detail.querySelector('img[alt="hero_anima"]');
      const feedback = dlg.innerText.includes('已重設預覽圖');
      return setBtn && !hasReset && !hasCoverImg && feedback;
    })()`,
    8000,
  );
  app.check(
    "resetting custom cover removes the preview image and switches to Set preview image",
    Object.keys(readConfig().loraCovers ?? {}).length === 0,
    JSON.stringify(readConfig().loraCovers),
  );

  // 6. Trigger copy buttons give feedback (copied or clipboard error).
  await app.exec(`(() => {
    const dlg = ${dialogJs};
    window.__preCopyGridH = dlg?.querySelector('section')?.getBoundingClientRect().height;
    const b = dlg?.querySelector('button[aria-label="複製觸發詞：hero_style"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const feedback = await app.poll(
    "trigger copy feedback",
    `(() => { const d = ${dialogJs}; const e = d?.querySelector('[role=status],[role=alert]'); return e && e.textContent.trim() && d.querySelector('section').getBoundingClientRect().height === window.__preCopyGridH ? e.textContent.trim() : null; })()`,
    4000,
  );
  app.check("copy trigger gives feedback without resizing card grid", /已複製|複製失敗|Failed/.test(feedback), feedback);

  // 7. Favorite toggle writes config (soft_light_ilxl becomes favorite).
  await app.exec(`(() => {
    const dlg = ${dialogJs};
    const card = dlg.querySelector('button[aria-pressed][aria-label="soft_light_ilxl"]');
    const star = card?.parentElement.querySelector('button[aria-label="收藏"]');
    if (!star) return false;
    star.click();
    return true;
  })()`);
  await app.poll(
    "favorite persisted",
    () => (readConfig().loraFavorites ?? []).some((p) => p.includes("soft_light_ilxl")),
    5000,
  );
  app.check(
    "favorite star updates persisted favorites",
    (readConfig().loraFavorites ?? []).some((p) => p.includes("soft_light_ilxl")),
    JSON.stringify(readConfig().loraFavorites),
  );

  // 8. Screenshot with browser open, hero already selected immediately and no footer buttons.
  const noFooterBtns = await app.exec(`(() => {
    const dlg = ${dialogJs};
    return ![...dlg.querySelectorAll('button')].some(b => ['取消', '完成'].includes(b.textContent.trim()));
  })()`);
  app.check("Cancel and Done footer buttons are removed", noFooterBtns);
  const shotOk = await app.captureScreenshot(shotOut);
  app.check("LoRA browser screenshot captured", shotOk, shotOut);

  // 9. Clicking a card immediately toggles it in the workspace; close via X keeps selection.
  const workspaceRangesJs = `[...document.querySelectorAll('input[type=range]')].map(i => ({ a: i.getAttribute('aria-label'), v: i.value }))`;
  const heroAlreadyApplied = await app.poll(
    "hero already applied to workspace without Done",
    `return (${workspaceRangesJs}).length === 1 ? (${workspaceRangesJs}) : null;`,
    3000,
  );
  app.check("card click adds LoRA to workspace immediately while dialog stays open", heroAlreadyApplied?.[0]?.a === "Hero Style" && Boolean(await app.exec(`return !!${dialogJs};`)), JSON.stringify(heroAlreadyApplied));

  await clickCard("soft_light_ilxl");
  const twoSelected = await app.poll(
    "soft_light_ilxl added immediately",
    `return (${workspaceRangesJs}).length === 2 ? (${workspaceRangesJs}) : null;`,
    5000,
  );
  app.check("second card click immediately adds second LoRA without closing dialog", twoSelected.length === 2 && Boolean(await app.exec(`return !!${dialogJs};`)), JSON.stringify(twoSelected));

  await clickCard("soft_light_ilxl");
  const toggledOff = await app.poll(
    "soft_light_ilxl removed immediately on second click",
    `return (${workspaceRangesJs}).length === 1 ? (${workspaceRangesJs}) : null;`,
    5000,
  );
  app.check("clicking selected card again removes it immediately", toggledOff.length === 1 && toggledOff[0].a === "Hero Style", JSON.stringify(toggledOff));

  await clickCard("soft_light_ilxl");
  await app.poll("soft_light_ilxl re-added", `return (${workspaceRangesJs}).length === 2;`, 3000);
  await app.exec(`(() => {
    const b = ${dialogJs}?.querySelector('button[aria-label="關閉"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await app.poll("LoRA browser closed via X", `return !${dialogJs};`, 5000);
  const selectedInWorkspace = await app.poll(
    "selected LoRAs in sidebar after close",
    `(() => {
      const ranges = ${workspaceRangesJs};
      return ranges.length === 2 && ranges.some(r => (r.a ?? '') === 'Hero Style') && ranges.some(r => (r.a ?? '').includes('soft_light_ilxl')) ? ranges : null;
    })()`,
    5000,
  );
  app.check(
    "immediate selection persists after closing with X",
    selectedInWorkspace.length === 2 && selectedInWorkspace.every((r) => r.v === "1"),
    JSON.stringify(selectedInWorkspace),
  );
  app.check("hero output name (Hero Style) is used for the selected LoRA label", selectedInWorkspace.some((r) => r.a === "Hero Style"), JSON.stringify(selectedInWorkspace));
  void cfg;} catch (e) {
  app.check("LoRA browser e2e completed without exception", false, String(e?.message ?? e).slice(0, 500));
}

finish(app, "lora-browser");
