#!/usr/bin/env node
/**
 * Sngtoo design-system lint (docs/design-system.md).
 * Flags: --list (all violations), --json (machine report), --update-baseline (shrink only).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "src");
const CSS_FILE = "src/index.css";
const I18N_FILE = "src/i18n.ts";
const BASELINE_PATH = path.join(ROOT, "scripts", "design-lint-baseline.json");
const EXCEPTIONS_PATH = path.join(ROOT, "scripts", "design-lint-exceptions.json");

const args = new Set(process.argv.slice(2));
const FLAG = { json: args.has("--json"), list: args.has("--list"), updateBaseline: args.has("--update-baseline") };

const RULES = {
  "DS-TOKEN-CONTRAST": { level: "MUST", summary: "Required tokens exist and meet WCAG 2.2 AA contrast/focus thresholds", hard: true },
  "DS-TOKEN-COLOR": { level: "MUST", summary: "No raw named palette utilities in TSX; use semantic token utilities" },
  "DS-TOKEN-HEX": { level: "MUST", summary: "No raw #hex / rgb() / rgba() colors in TSX outside token definitions" },
  "DS-TOKEN-RADIUS": { level: "MUST", summary: "Use rounded-chip|control|card|overlay|pill" },
  "DS-TOKEN-TYPE": { level: "MUST", summary: "Use text-2xs|xs|sm|base scale tokens (no arbitrary text-[Npx])" },
  "DS-TOKEN-SPACE": { level: "MUST", summary: "Use spacing scale/tokens for padding, margin, gap and space-*" },
  "DS-A11Y-FOCUS": { level: "MUST", summary: "outline-none requires ds-focus-ring or an explicit focus-visible ring" },
  "DS-A11Y-NAME": { level: "MUST", summary: "Icon-only buttons and form controls have a programmatic accessible name" },
  "DS-A11Y-DIALOG": { level: "MUST", summary: "Modal overlays expose role=dialog|alertdialog and aria-modal=true" },
  "DS-CONTROL-SWITCH": { level: "MUST", summary: "role=switch is implemented only by src/components/Switch.tsx" },
  "DS-CONTROL-CHECKBOX": { level: "MUST", summary: "Native type=checkbox is reserved for src/components/Checkbox.tsx" },
  "DS-I18N-KEY": { level: "MUST", summary: "en / zh-TW / ja dictionaries have identical, non-empty keys", hard: true },
  "DS-I18N-PLACEHOLDER": { level: "MUST", summary: "Interpolation placeholders ({name}) match across en / zh-TW / ja" },
  "DS-I18N-PAREN": { level: "MUST", summary: "Parentheses only carry shortcuts, flags/identifiers, syntax examples, or short traits" },
  "DS-I18N-TERM": { level: "MUST", summary: "zh-TW UI copy uses Taiwan terminology from the glossary" },
  "DS-I18N-ELLIPSIS": { level: "MUST", summary: "UI copy uses single-character ellipsis … instead of ..." },
  "DS-I18N-HARDCODED": { level: "MUST", summary: "aria-label, title, and placeholder strings come from src/i18n.ts" },
  "DS-META-EXCEPTION": { level: "MUST", summary: "Exceptions are valid, unexpired, used, and baseline only shrinks", hard: true },
};

const violations = new Map();
const hardErrors = [];
const norm = (s) => String(s).replace(/\s+/g, " ").trim();
const rel = (file) => path.relative(ROOT, file).replace(/\\/g, "/");
const snippet = (node, sf, max = 120) => {
  const t = norm(node.getText(sf));
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
function addViolation(rule, file, detail, count = 1) {
  const clean = norm(detail).slice(0, 180);
  const key = `${rule}::${file}::${clean}`;
  const cur = violations.get(key);
  if (cur) cur.count += count;
  else violations.set(key, { rule, file, detail: clean, count });
}
const addHardError = (rule, file, detail) => hardErrors.push({ rule, file, detail: norm(detail) });
const walkFiles = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
};

// --- Tokens & WCAG 2.2 AA contrast ---

function parseColor(raw) {
  const v = raw.trim().toLowerCase();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  const m = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { r: +m[1], g: +m[2], b: +m[3], a };
}
const chanLum = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ({ r, g, b }) => 0.2126 * chanLum(r) + 0.7152 * chanLum(g) + 0.0722 * chanLum(b);
const over = (fg, bg) => fg.a < 1 ? { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 } : fg;
const contrast = (a, b) => { const [l1, l2] = [lum(a), lum(b)]; return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

function checkTokens() {
  const css = fs.readFileSync(path.join(ROOT, CSS_FILE), "utf8");
  const tokens = new Map([...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]));
  const colorNames = [
    "canvas", "sunken", "inset", "surface", "raised", "scrim", "state-hover", "state-active",
    "line-subtle", "line-strong", "line-control", "line-accent", "line-danger", "line-warning", "line-success", "line-info",
    "fg-strong", "fg", "fg-muted", "fg-subtle", "fg-disabled", "fg-on-accent", "fg-accent", "fg-danger", "fg-warning", "fg-success", "fg-info",
    "accent", "accent-solid", "accent-solid-hover", "accent-solid-active", "accent-soft", "accent-subtle",
    "control-off", "danger", "danger-soft", "warning", "warning-soft", "success", "success-soft", "info", "info-soft", "focus-ring",
  ];
  const required = [
    "--text-2xs", "--text-xs", "--text-sm", "--text-base",
    ...colorNames.map((n) => `--color-${n}`),
    "--radius-chip", "--radius-control", "--radius-card", "--radius-overlay", "--radius-pill",
    "--spacing-target", "--spacing-control-sm", "--spacing-control-md", "--spacing-control-lg",
    "--spacing-icon-sm", "--spacing-icon-md", "--spacing-icon-lg", "--focus-ring-width", "--focus-ring-offset",
  ];
  for (const t of required) if (!tokens.has(t)) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `missing required token ${t}`);
  if (!/\.ds-focus-ring:focus-visible\s*\{[^}]*outline\s*:[^}]*var\(--color-focus-ring\)/s.test(css)) {
    addHardError("DS-TOKEN-CONTRAST", CSS_FILE, "missing .ds-focus-ring:focus-visible outline rule");
  }
  if (!(parseFloat(tokens.get("--focus-ring-width") ?? "0") >= 2)) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, "--focus-ring-width must be at least 2px");
  if (!/^2px$/.test(tokens.get("--focus-ring-offset") ?? "")) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, "--focus-ring-offset must be 2px");

  for (const [tok, minPx] of [["--text-2xs", 12], ["--text-xs", 13], ["--text-sm", 14], ["--text-base", 16]]) {
    const val = tokens.get(tok) ?? "";
    const m = val.match(/^calc\(\s*([\d.]+)px\s*\*\s*var\(--ui-scale/);
    if (!m) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `${tok} must use calc(Npx * var(--ui-scale, 1)): ${val}`);
    else if (+m[1] < minPx) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `${tok} base size ${m[1]}px is below the ${minPx}px minimum`);
    if (m && !(parseFloat(tokens.get(`${tok}--line-height`) ?? "0") >= 1.4)) {
      addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `${tok}--line-height must be at least 1.4 (got ${tokens.get(`${tok}--line-height`) ?? "missing"})`);
    }
  }

  const colors = new Map();
  for (const n of colorNames) {
    const p = parseColor(tokens.get(`--color-${n}`) ?? "");
    if (!p) addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `cannot parse color token --color-${n}`);
    else colors.set(n, p);
  }
  const surfaces = ["canvas", "sunken", "surface", "raised"];
  const pairs = [
    ...["fg", "fg-strong", "fg-muted", "fg-subtle", "fg-accent", "fg-danger", "fg-warning", "fg-success", "fg-info"]
      .flatMap((fg) => surfaces.map((bg) => [fg, bg, 4.5, bg])),
    ...surfaces.map((bg) => ["fg-disabled", bg, 3, bg]),
    ...[["fg-danger", "danger-soft"], ["fg-warning", "warning-soft"], ["fg-success", "success-soft"], ["fg-info", "info-soft"], ["fg-accent", "accent-soft"]]
      .flatMap(([fg, soft]) => ["surface", "raised"].map((bg) => [fg, soft, 4.5, bg])),
    ...["accent-solid", "accent-solid-hover", "accent-solid-active", "danger"].map((s) => ["fg-on-accent", s, 4.5, s]),
    ...surfaces.flatMap((bg) => ["line-control", "control-off", "accent", "focus-ring", "danger", "warning", "success", "info"].map((fg) => [fg, bg, 3, bg])),
    ["fg-strong", "accent", 3, "accent"],
    ["fg-strong", "control-off", 3, "control-off"],
  ];
  for (const [fgName, bgName, min, baseName] of pairs) {
    const [fg, bgRaw, base] = [colors.get(fgName), colors.get(bgName), colors.get(baseName)];
    if (!fg || !bgRaw || !base) continue;
    const bg = over(bgRaw, base);
    const ratio = contrast(over(fg, bg), bg);
    if (ratio + 0.005 < min) {
      addHardError("DS-TOKEN-CONTRAST", CSS_FILE, `${fgName} on ${bgName}${bgRaw.a < 1 ? ` over ${baseName}` : ""} = ${ratio.toFixed(2)}:1, need ${min}:1`);
    }
  }
}

// --- TSX scans ---

const LITERAL_CHECKS = [
  ["DS-TOKEN-COLOR", /\b(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|accent|outline|decoration|divide|placeholder|caret|ring-offset)-(?:zinc|indigo|slate|gray|neutral|red|amber|emerald|green|blue|sky|rose|orange|yellow|violet|purple|fuchsia|teal|pink|white|black)(?:-[0-9]{2,3})?(?:\/(?:[0-9]+(?:\.[0-9]+)?|\[[0-9.]+\]))?\b/g],
  ["DS-TOKEN-HEX", /#[0-9a-fA-F]{3,8}\b/g],
  ["DS-TOKEN-HEX", /\brgba?\([^)]*\)/g, (m) => m.slice(0, 80)],
  ["DS-TOKEN-RADIUS", /\brounded(?:-(?:[a-z0-9]+|\[[^\]]*\]))*(?:\/[0-9]+)?\b/g, (m) => (/^rounded-(?:(?:t|b|l|r|tl|tr|bl|br|s|e|ss|se|es|ee)-)?(?:chip|control|card|overlay|pill)$/.test(m) ? null : m)],
  ["DS-TOKEN-TYPE", /\btext-\[[^\]]*(?:px|rem|em|pt|%)[^\]]*\]/g],
  ["DS-TOKEN-SPACE", /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y)-\[[^\]]+\]/g],
];

function scanLiterals(file, sf) {
  const walk = (node) => {
    const texts = [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) texts.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      texts.push(node.head.text);
      for (const s of node.templateSpans) { texts.push(s.literal.text); walk(s.expression); }
    } else ts.forEachChild(node, walk);
    for (const text of texts) {
      if (!text) continue;
      for (const [rule, re, map] of LITERAL_CHECKS) {
        for (const m of text.matchAll(re)) {
          const detail = map ? map(m[0]) : m[0];
          if (detail) addViolation(rule, file, detail);
        }
      }
    }
  };
  walk(sf);
}

const joinStatic = (a, b) => (a === null && b === null ? null : `${a ?? "{}"} ${b ?? "{}"}`);
function exprStaticText(e) {
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) {
    let out = e.head.text, has = out.length > 0;
    for (const s of e.templateSpans) {
      const inner = exprStaticText(s.expression);
      if (inner !== null || s.literal.text.length > 0) has = true;
      out += `{${inner ?? ""}}${s.literal.text}`;
    }
    return has ? out : null;
  }
  if (ts.isParenthesizedExpression(e)) return exprStaticText(e.expression);
  if (ts.isConditionalExpression(e)) return joinStatic(exprStaticText(e.whenTrue), exprStaticText(e.whenFalse));
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return joinStatic(exprStaticText(e.left), exprStaticText(e.right));
  return null;
}
const staticTextOf = (init) => !init ? "true" : (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) ? init.text : (ts.isJsxExpression(init) ? exprStaticText(init.expression) : null);

function getAttrs(opening, sf) {
  const map = new Map();
  for (const prop of opening.attributes.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    const name = prop.name.getText(sf);
    map.set(name, { raw: prop.initializer ? prop.initializer.getText(sf) : "true", staticText: staticTextOf(prop.initializer) });
  }
  return map;
}

const hasTextInJsx = (node, sf) => (ts.isJsxElement(node) || ts.isJsxFragment(node)) && node.children.some((c) => childHasText(c, sf));
function exprHasText(e, sf) {
  if (!e || ts.isJsxSelfClosingElement(e)) return false;
  if (ts.isJsxElement(e) || ts.isJsxFragment(e)) return hasTextInJsx(e, sf);
  if (ts.isParenthesizedExpression(e)) return exprHasText(e.expression, sf);
  if (ts.isConditionalExpression(e)) return exprHasText(e.whenTrue, sf) || exprHasText(e.whenFalse, sf);
  return true;
}
const childHasText = (c, sf) => ts.isJsxText(c) ? c.getText(sf).trim().length > 0 : ts.isJsxExpression(c) ? exprHasText(c.expression, sf) : hasTextInJsx(c, sf);
const hasAriaName = (attrs) => ["aria-label", "aria-labelledby"].some((k) => { const a = attrs.get(k); return !!a && (a.staticText === null || a.staticText.trim().length > 0); });
const openingOf = (n) => (ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null);

function scanJsxFile(file, sf) {
  const htmlForIds = new Set();
  const prescan = (node) => {
    const op = openingOf(node);
    if (op && op.tagName.getText(sf) === "label") {
      const attrs = getAttrs(op, sf);
      for (const k of ["htmlFor", "for"]) if (attrs.get(k)?.staticText) htmlForIds.add(attrs.get(k).staticText);
    }
    ts.forEachChild(node, prescan);
  };
  prescan(sf);

  const hasModalDialog = (root) => {
    let found = false;
    const walk = (n) => {
      if (found) return;
      const op = openingOf(n);
      if (op) {
        const a = getAttrs(op, sf);
        const role = a.get("role")?.staticText;
        const m = a.get("aria-modal");
        const okRole = role && role.split(/\s+/).every((r) => r === "dialog" || r === "alertdialog");
        if (okRole && m && (m.staticText === "true" || /(?:^|[^a-z])true(?:[^a-z]|$)/.test(m.raw))) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(root);
    return found;
  };

  const visit = (node, inLabel) => {
    const op = openingOf(node);
    if (!op) return ts.forEachChild(node, (c) => visit(c, inLabel));
    const tag = op.tagName.getText(sf);
    const attrs = getAttrs(op, sf);
    const cls = attrs.get("className")?.raw ?? "";
    const snip = snippet(node, sf);

    if (attrs.get("role")?.staticText === "switch" && file !== "src/components/Switch.tsx") addViolation("DS-CONTROL-SWITCH", file, snip);
    if (tag === "input" && attrs.get("type")?.staticText === "checkbox" && file !== "src/components/Checkbox.tsx") addViolation("DS-CONTROL-CHECKBOX", file, snip);
    if (["button", "input", "select", "textarea", "a"].includes(tag) && /\boutline-none\b/.test(cls) && !/\bds-focus-ring\b/.test(cls) && !/focus-visible:/.test(cls)) {
      addViolation("DS-A11Y-FOCUS", file, snip);
    }
    if (tag === "button" && !hasAriaName(attrs) && !(ts.isJsxElement(node) && node.children.some((c) => childHasText(c, sf)))) {
      addViolation("DS-A11Y-NAME", file, snip);
    }
    if (["input", "select", "textarea"].includes(tag) && !(tag === "input" && attrs.get("type")?.staticText === "hidden")) {
      const t = attrs.get("title");
      const id = attrs.get("id")?.staticText;
      if (!hasAriaName(attrs) && !(t && (t.staticText === null || t.staticText.trim().length > 0)) && !inLabel && !(id && htmlForIds.has(id))) {
        addViolation("DS-A11Y-NAME", file, snip);
      }
    }
    if (/\bfixed\s+inset-0\b/.test(cls) && /(?:bg-black|backdrop-blur)/.test(cls) && !hasModalDialog(node)) addViolation("DS-A11Y-DIALOG", file, snip);
    for (const k of ["aria-label", "title", "placeholder"]) {
      const a = attrs.get(k);
      if (a && a.staticText !== null && /\p{L}/u.test(a.staticText)) addViolation("DS-I18N-HARDCODED", file, `${k}: ${snip}`);
    }
    ts.forEachChild(node, (c) => visit(c, inLabel || tag === "label"));
  };
  visit(sf, false);
}

// --- i18n checks ---

const LANGS = ["en", "zh-TW", "ja"];
const STANDALONE_PARENS = new Set(["選填", "內建 / 自動", "無", "optional", "built-in / auto", "none", "任意", "内蔵 / 自動", "なし", "根目錄", "root", "ルート"]);
const APPROVED_PARENS = new Set([
  "-1 = random", "-1 = ランダム", "-1 為隨機", "低速", "快速", "快速高畫質", "省 VRAM", "省顯存", "高速", "高速・高画質", "較慢",
  "fast", "Fast HD", "slow", "Hires", "Img2Img", "ONNX", "Outpaint", "Ref Images", "Reference Images", "Scribble", "Seamless", "Sketch", "sdxl-controlnet",
]);
const PAREN_TECH = [
  /^--[a-z0-9-]+$/i,
  /^(?:Ctrl|Alt|Shift|Cmd|Meta)\+[A-Za-z0-9+]+$/,
  /^[a-z][a-z0-9]*:\d+(?:\.\d+)?$/i,
  /^[a-z0-9-]+\.(?:exe|pth|safetensors|onnx|json|ts|tsx|css|md)$/i,
  /^[A-Za-z0-9._-]{1,12}(?:\s*\/\s*[A-Za-z0-9._-]{1,12})+$/,
];
const ZH_BANNED = {
  高清: "高畫質", 默認: "預設", 缺省: "預設", 質量: "品質", 保存: "儲存", 視頻: "影片", 軟件: "軟體", 硬件: "硬體",
  網絡: "網路", 加載: "載入", 文件夾: "資料夾", 信息: "資訊", 設置: "設定", 界面: "介面", 鼠標: "滑鼠", 點擊: "點選",
  拖拽: "拖曳", 用戶: "使用者", 創建: "建立", 導出: "匯出", 導入: "匯入", 分辨率: "解析度", 搜索: "搜尋", 選中: "選取",
  崩潰: "當機", 調試: "偵錯", 日志: "日誌", 緩存: "快取", 內存: "記憶體", 模塊: "模組", 數據: "資料", 服務器: "伺服器",
  端口: "連接埠", 鏈接: "連結", 粘貼: "貼上", 撤銷: "復原", 文件: "檔案", 菜單: "選單", 對話框: "對話方塊", 單擊: "點選",
  雙擊: "按兩下", 圖標: "圖示", 登錄: "登入", 反饋: "意見回饋", 博客: "部落格",
};

async function scanI18n() {
  const src = fs.readFileSync(path.join(ROOT, I18N_FILE), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  const dicts = Object.fromEntries(LANGS.map((l) => [l, mod.getDict(l)]));
  const keys = [...new Set(LANGS.flatMap((l) => Object.keys(dicts[l] ?? {})))].sort();
  const phSig = (v) => [...String(v).matchAll(/\{[a-zA-Z_][a-zA-Z0-9_]*\}/g)].map((m) => m[0]).sort().join(",");

  for (const key of keys) {
    const missing = LANGS.filter((l) => typeof dicts[l]?.[key] !== "string" || dicts[l][key].trim() === "");
    if (missing.length) addHardError("DS-I18N-KEY", I18N_FILE, `${key}: missing/empty in ${missing.join(", ")}`);
    if (typeof dicts.en?.[key] === "string") {
      const base = phSig(dicts.en[key]);
      for (const l of ["zh-TW", "ja"]) {
        if (typeof dicts[l]?.[key] === "string" && phSig(dicts[l][key]) !== base) {
          addViolation("DS-I18N-PLACEHOLDER", I18N_FILE, `${l}:${key} placeholders ${phSig(dicts[l][key]) || "(none)"} != en ${base || "(none)"}`);
        }
      }
    }
    for (const l of LANGS) {
      const value = dicts[l]?.[key];
      if (typeof value !== "string") continue;
      const whole = value.trim().match(/^[（(]([^（）()]{1,24})[）)]$/);
      if (whole) {
        if (!STANDALONE_PARENS.has(whole[1])) addViolation("DS-I18N-PAREN", I18N_FILE, `${l}:${key}: (${whole[1]})`);
      } else {
        for (const m of value.matchAll(/[（(]([^（）()]*)[）)]/g)) {
          if (m[1].split(/[,，]/).some((seg) => !APPROVED_PARENS.has(seg.trim()) && !PAREN_TECH.some((re) => re.test(seg.trim())))) {
            addViolation("DS-I18N-PAREN", I18N_FILE, `${l}:${key}: (${m[1]})`);
          }
        }
      }
      if (value.includes("...")) addViolation("DS-I18N-ELLIPSIS", I18N_FILE, `${l}:${key}: ${value}`);
      if (l === "zh-TW") {
        for (const [bad, good] of Object.entries(ZH_BANNED)) {
          if (value.includes(bad)) addViolation("DS-I18N-TERM", I18N_FILE, `${key}: ${bad} → ${good}`);
        }
      }
    }
  }
}

// --- Exceptions, baseline & report ---

const todayIso = () => new Date().toISOString().slice(0, 10);

function applyExceptions() {
  if (!fs.existsSync(EXCEPTIONS_PATH)) return;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(EXCEPTIONS_PATH, "utf8")); }
  catch (e) { return addHardError("DS-META-EXCEPTION", "scripts/design-lint-exceptions.json", `invalid JSON: ${e.message}`); }
  if (!Array.isArray(doc?.exceptions)) return addHardError("DS-META-EXCEPTION", "scripts/design-lint-exceptions.json", "expected { exceptions: [] }");
  const today = todayIso();
  doc.exceptions.forEach((entry, i) => {
    const label = `exceptions[${i}]`;
    const missing = ["rule", "file", "count", "reason", "owner", "expires"].filter((k) => entry?.[k] === undefined || entry?.[k] === "");
    if (missing.length) return addHardError("DS-META-EXCEPTION", label, `missing fields: ${missing.join(", ")}`);
    if (!RULES[entry.rule]) return addHardError("DS-META-EXCEPTION", label, `unknown rule ${entry.rule}`);
    if (RULES[entry.rule].hard) return addHardError("DS-META-EXCEPTION", label, `rule ${entry.rule} is not baseline/exception eligible`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.expires))) return addHardError("DS-META-EXCEPTION", label, "expires must be YYYY-MM-DD");
    if (entry.expires < today) return addHardError("DS-META-EXCEPTION", label, `expired ${entry.expires} (${entry.rule} ${entry.file})`);
    if (!Number.isInteger(entry.count) || entry.count < 1) return addHardError("DS-META-EXCEPTION", label, "count must be a positive integer");
    let rem = entry.count;
    const prefix = `${entry.rule}::${entry.file}::`;
    for (const key of [...violations.keys()].sort()) {
      if (rem <= 0) break;
      if (!key.startsWith(prefix) || (entry.detailContains && !key.includes(entry.detailContains))) continue;
      const v = violations.get(key);
      const take = Math.min(v.count, rem);
      v.count -= take;
      rem -= take;
      if (v.count <= 0) violations.delete(key);
    }
    if (rem > 0) addHardError("DS-META-EXCEPTION", label, `unused portion of exception (${entry.rule} ${entry.file}): ${rem} of ${entry.count} unmatched`);
  });
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
    if (!doc || typeof doc.violations !== "object") throw new Error("missing violations object");
    return doc;
  } catch (e) {
    addHardError("DS-META-EXCEPTION", "scripts/design-lint-baseline.json", `invalid baseline: ${e.message}`);
    return null;
  }
}

async function main() {
  checkTokens();
  for (const full of walkFiles(SRC_DIR).filter((f) => f.endsWith(".tsx")).sort()) {
    const file = rel(full);
    const sf = ts.createSourceFile(full, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    scanLiterals(file, sf);
    scanJsxFile(file, sf);
  }
  try { await scanI18n(); } catch (e) { addHardError("DS-I18N-KEY", I18N_FILE, `failed to load translation dictionaries: ${e.message}`); }
  applyExceptions();

  const baselineDoc = loadBaseline();
  const baseMap = baselineDoc?.violations ?? {};
  const rows = [...violations.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, v]) => ({ ...v, key, baseline: baseMap[key] ?? 0, delta: v.count - (baseMap[key] ?? 0) }));
  const newViolations = FLAG.updateBaseline && !baselineDoc ? [] : rows.filter((r) => r.delta > 0).map((r) => ({ ...r, extra: r.delta }));
  const stale = Object.entries(baseMap).filter(([k, n]) => (violations.get(k)?.count ?? 0) < n).map(([key, baseline]) => ({ key, baseline, current: violations.get(key)?.count ?? 0 }));

  if (FLAG.updateBaseline) {
    if (hardErrors.length || (baselineDoc && newViolations.length)) {
      console.error(hardErrors.length ? "Refusing to update baseline while hard errors exist:" : `Refusing to update baseline: ${newViolations.length} key(s) would grow the baseline.`);
      for (const e of hardErrors) console.error(`  [${e.rule}] ${e.file}: ${e.detail}`);
      for (const v of newViolations.slice(0, 40)) console.error(`  [${v.rule}] ${v.file}: ${v.detail} (+${v.extra})`);
      process.exit(1);
    }
    const sorted = Object.fromEntries([...violations.keys()].sort().map((k) => [k, violations.get(k).count]));
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify({ version: 1, generatedAt: todayIso(), policy: "Legacy violations only. This baseline may shrink, never grow. Fix violations or add an expiring entry to design-lint-exceptions.json.", violations: sorted }, null, 2)}\n`);
    return console.log(`Wrote scripts/design-lint-baseline.json (${rows.length} keys, ${rows.reduce((s, r) => s + r.count, 0)} violations).`);
  }

  const summary = Object.fromEntries(Object.keys(RULES).map((rule) => {
    const list = rows.filter((r) => r.rule === rule);
    const baselineTotal = Object.entries(baseMap).filter(([k]) => k.startsWith(`${rule}::`)).reduce((s, [, n]) => s + n, 0);
    return [rule, {
      level: RULES[rule].level, summary: RULES[rule].summary,
      current: list.reduce((s, r) => s + r.count, 0),
      baseline: list.reduce((s, r) => s + Math.min(r.baseline, r.count), 0),
      baselineTotal,
      new: list.filter((r) => r.delta > 0).reduce((s, r) => s + r.delta, 0),
      stale: stale.filter((s) => s.key.startsWith(`${rule}::`)).length,
    }];
  }));
  const ok = hardErrors.length === 0 && newViolations.length === 0;

  if (FLAG.json) {
    console.log(JSON.stringify({ ok, hardErrors, summary, newViolations, stale, violations: FLAG.list ? rows : undefined }, null, 2));
  } else {
    console.log("Sngtoo design lint (docs/design-system.md MUST rules)\n");
    console.log(`${"Rule".padEnd(22)} ${"Lvl".padEnd(5)} ${"Current".padStart(8)} ${"Baseline".padStart(9)} ${"New".padStart(5)} ${"Stale".padStart(6)}`);
    for (const [rule, s] of Object.entries(summary)) {
      if (s.current === 0 && s.baselineTotal === 0 && !hardErrors.some((e) => e.rule === rule)) continue;
      console.log(`${rule.padEnd(22)} ${s.level.padEnd(5)} ${String(s.current).padStart(8)} ${String(s.baselineTotal).padStart(9)} ${String(s.new).padStart(5)} ${String(s.stale).padStart(6)}`);
    }
    if (hardErrors.length) { console.log("\nHard errors:"); for (const e of hardErrors) console.log(`  [${e.rule}] ${e.file}: ${e.detail}`); }
    if (newViolations.length) { console.log("\nNew violations:"); for (const v of newViolations) console.log(`  [${v.rule}] ${v.file}: ${v.detail} (+${v.extra})`); }
    if (stale.length && !FLAG.list) console.log(`\n${stale.length} baseline entr${stale.length === 1 ? "y has" : "ies have"} shrunk; run --update-baseline to lock in.`);
    if (FLAG.list) { console.log("\nCurrent violations:"); for (const r of rows) console.log(`  ${String(r.count).padStart(4)}  [${r.rule}] ${r.file}: ${r.detail}`); }
    const total = rows.reduce((s, r) => s + r.count, 0);
    console.log(ok ? `\n✓ Pass: no new violations or hard errors. ${total} legacy baseline violation${total === 1 ? "" : "s"} remain.` : `\n✗ Fail: ${newViolations.length} new baseline-breach key(s), ${hardErrors.length} hard error(s).`);
  }
  if (!ok) process.exit(1);
}

await main();
