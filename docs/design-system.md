# Sngtoo Design System

Single source of truth for Sngtoo's desktop UI. `AGENTS.md` and `docs/agent-guidelines.md` link here rather than duplicating UI rules.

- **Tokens:** `src/index.css` (normative; keep tables below in sync)
- **Copy dictionary:** `src/i18n.ts` (`en` / `zh-TW` / `ja`)
- **Automated lint:** `npm run design:lint` (`scripts/design-lint.mjs`)
- **Baseline & exceptions:** `scripts/design-lint-baseline.json` (ratchet-only, may only shrink) and `scripts/design-lint-exceptions.json` (requires `owner`, `reason`, `expires`)
- **Standards:** WCAG 2.2 Level AA · [W3C ARIA APG](https://www.w3.org/WAI/ARIA/apg/patterns/)

---

## 1. Design Tokens (`src/index.css`)

**MUST:** Use semantic token utilities in new or modified JSX. Do not add raw palette classes (`text-zinc-400`, `bg-white/5`), raw `#hex`/`rgb()`/`rgba()` values, non-token radii (`rounded-md`, `rounded-full`), arbitrary font sizes (`text-[10px]`), or arbitrary spacing (`p-[5px]`). Token changes must pass `DS-TOKEN-CONTRAST`.

### Colors

| Group | Tokens (Tailwind utilities) | Role & contrast threshold |
| --- | --- | --- |
| **Surfaces** | `canvas` (`#0e0f12`), `sunken` (`#0c0d11`), `inset` (`#0b0c0f`), `surface` (`#12141a`), `raised` (`#15171d`), `scrim` (`rgba(0,0,0,.7)`), `state-hover` (`rgba(255,255,255,.06)`), `state-active` (`rgba(255,255,255,.10)`) | App background, inputs/wells, code blocks, panels/cards, modals/menus, overlays, interactive hover/active tints |
| **Text** | `fg-strong` (`#fff`), `fg` (`#e6e8ec`), `fg-muted` (`#a1a1aa`), `fg-subtle` (`#8e919c`), `fg-disabled` (`#71717a`), `fg-on-accent` (`#fff`), `fg-accent` (`#a5b4fc`), `fg-danger` (`#fca5a5`), `fg-warning` (`#fcd34d`), `fg-success` (`#6ee7b7`), `fg-info` (`#7dd3fc`) | All text ≥ **4.5:1** on `canvas`/`sunken`/`surface`/`raised` (`fg-disabled` ≥ 3:1, disabled only). Max token is 16px, so all text uses the 4.5:1 normal-text bar. |
| **Lines & focus** | `line-subtle` (`white/.08`), `line-strong` (`white/.16`), `line-control` (`#6b6e7a`), `line-accent`, `line-danger`, `line-warning`, `line-success`, `line-info`, `focus-ring` (`#a5b4fc`) | `line-subtle` is decorative only; interactive borders use `line-control` (≥ 3:1). Focus uses `.ds-focus-ring` (2px solid `#a5b4fc`, 2px offset, `:focus-visible`). |
| **Accent & status** | `accent` (`#6366f1`, non-text only — never white text on it), `accent-solid` (`#5e61ee`), `accent-solid-hover` (`#585be8`), `accent-solid-active` (`#5457e5`), `accent-soft`, `accent-subtle`, `control-off` (`#6b6e7a`), `danger` (`#dc2626`), `danger-soft`, `warning` (`#f59e0b`), `warning-soft`, `success` (`#34d399`), `success-soft`, `info` (`#38bdf8`), `info-soft` | Primary filled buttons use `bg-accent-solid text-fg-on-accent` (≥ 4.5:1). Switch tracks use `bg-accent` / `bg-control-off` with `bg-fg-strong` thumb (≥ 3:1). Do not use raw feature hues (`violet`/`fuchsia`/`teal`/`pink`/`rose`) for UI chrome; canvas/domain palette data uses expiring exceptions. |

### Radius, Typography & Sizing

- **Radius:** `rounded-chip` (`4px`), `rounded-control` (`6px`), `rounded-card` (`8px`), `rounded-overlay` (`12px`), `rounded-pill` (`9999px`). Directional variants (`rounded-t-overlay`) use the same tokens.
- **Typography** (all scale with `--ui-scale`, enforced minimums + `line-height >= 1.4`):
  - `text-2xs`: `12px` / `1.4` (shortcuts, dense metadata — never body copy)
  - `text-xs`: `13px` / `1.45` (buttons, inputs, panel labels)
  - `text-sm`: `14px` / `1.5` (panel body, settings rows)
  - `text-base`: `16px` / `1.5` (dialog titles with `font-semibold`, primary body)
  - Weights: `font-normal` (400), `font-medium` (500), `font-semibold` (600) only. Use `font-mono` for paths, numbers, code, and shortcuts.
- **Sizing tokens:** `target` (`24px`, WCAG 2.5.8 minimum hit box), `control-sm` (`24px`), `control-md` (`28px`), `control-lg` (`32px`), `icon-sm` (`14px`), `icon-md` (`16px`), `icon-lg` (`20px`).
- **Spacing:** Use standard Tailwind steps (`gap-1`/`1.5` icon-to-label, `px-2`/`2.5`/`3.5` controls, `p-2.5`–`p-4` cards, `px-5 py-3.5` modal headers/footers). No arbitrary spacing utilities.
- **Focus:** Pair interactive controls with `ds-focus-ring`; never use `outline-none` without `ds-focus-ring` or an explicit `focus-visible:` ring. If clipped by `overflow-hidden`, pad or use `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring`.

---

## 2. Control Selection (ARIA APG) & Approved Components

Pick the control by **when it takes effect** and **what it changes**:

| Need | Control | APG Semantics & Rules |
| --- | --- | --- |
| Immediate on/off setting (toggles, layers, feature flags) | **`Switch`** (`src/components/Switch.tsx`) | `role="switch"` + `aria-checked`; `sm` (28×16 track, 32×24 hit), `md` (36×20), `lg` (44×24); supports `loading` (`aria-busy`, keeps focus). Never build a second switch or use `type="checkbox"` for immediate toggles. |
| Deferred form option, multi-select, or consent | **`Checkbox`** (`src/components/Checkbox.tsx` when needed) | Native checkbox + 24×24 hit area; supports `indeterminate`. Reserved for deferred submit / multi-select. |
| Trigger an action | **`Button`** / **`IconButton`** | Variants: `primary` (`bg-accent-solid`), `secondary` (`bg-sunken border-line-control`), `ghost`, `danger` (`bg-danger`). Sizes: `sm` 24 / `md` 28 / `lg` 32, `rounded-control`. Loading keeps label & width (`aria-busy`). Icon-only buttons require i18n `aria-label` and recognizable icons only. |
| Single/multi-line text or option list | **`Input`** / **`Textarea`** / **`Select`** | `bg-sunken border-line-control rounded-control ds-focus-ring`. Programmatic `<label htmlFor>` or i18n `aria-label` (never placeholder-only). Invalid state: `aria-invalid`, `aria-describedby` error text + correction hint (never red border alone). |
| 2–5 mutually exclusive values | **`SegmentedControl`** | `role="radiogroup"` / `role="radio"`, roving tabindex, arrow/Home/End keys, single active highlight. Use `Select` if >4–5 items. |
| Switch between content panels | **`Tabs`** | `tablist` / `tab` (`aria-selected`, `aria-controls`) / `tabpanel`; arrows + Home/End; single active indicator (not color alone). |
| Numeric range | **`Slider`** / **`SliderField`** | Native `<input type="range">` (24px hit height) + monospace readout; the readout is clickable to edit as text (click or Enter/Space opens an inline text input; Enter/blur commits the clamped/snapped value, Esc cancels; ≥24×24px hit target + `ds-focus-ring`). Text entry uses `SliderField`'s `editMin`/`editMax` theoretical bounds, which may be wider than the slider thumb range (`min`/`max`) but must never exceed the limits the backend/workspace actually accept — the thumb pins at the slider end while the stored value keeps the typed value. The selected-LoRA weight row uses the same `EditableNumber` readout with its −3…3 theoretical bounds (non-drag alternative, WCAG 2.5.7). |
| Visual grouping | **`Card` / `Panel`** | `rounded-card border-line-subtle bg-surface` (or `bg-sunken` inset). Never nest `<button>` inside `<button>`. |
| Modal / destructive confirmation / drawer | **`Dialog`** / **`AlertDialog`** / **`Drawer`** | `bg-scrim` overlay + `role="dialog"\|"alertdialog"` + `aria-modal="true"` + `aria-labelledby`. Trap focus, Esc to close (except busy/destructive confirm), restore focus to trigger. `AlertDialog` defaults focus to the safe action. Auto-updating drawers (e.g. logs) must allow pausing auto-scroll (WCAG 2.2.2). |
| Command menu / right-click menu | **`Menu` / `ContextMenu`** | `role="menu"` / `role="menuitem"`, arrows/Home/End/Esc/typeahead, viewport clamping. |
| Status pill / feedback banner | **`StatusBadge`** / **`InlineNotice`** | Non-interactive; always pair color/dot with text. Non-urgent updates use `role="status"`, blocking errors use `role="alert"`. |
| Short hint / collapsible section | **`Tooltip`** / **`Disclosure`** | Tooltip appears on hover **and** focus, stays hoverable, dismisses on Esc (WCAG 1.4.13); never holds essential info. Disclosure uses `aria-expanded` + `aria-controls` + rotating chevron; collapsed content must unmount or be `hidden` (removed from Tab order). |

**Alignment rule (lesson learned):** In flex toolbars/menu bars, never wrap an `inline-flex` button inside a plain block `<div className="relative">` (inline baseline shifts it 1–2px). Use `relative flex` so same-row control centers stay within ≤ 0.5px.

---

## 3. WCAG 2.2 AA & UX Rules

### Accessibility (MUST)
- **Contrast:** Text ≥ 4.5:1; control borders, switch track/thumb, focus rings, and state graphics ≥ 3:1 (1.4.3, 1.4.11).
- **Not color alone:** Pair color with text, thumb position, border/underline indicator, or ARIA state (1.4.1). Only one active highlight per tablist/nav/group.
- **Target size:** Every interactive target ≥ 24×24 CSS px (2.5.8).
- **Keyboard & focus:** Full keyboard operation, no traps, DOM order matches visual order, focus never obscured by sticky headers/footers or `overflow-hidden` (2.1.1, 2.1.2, 2.4.3, 2.4.7, 2.4.11).
- **Editable slider readouts (MUST):** Parameter sliders rendered with `SliderField` and the selected-LoRA weight row must let users click the number to edit it directly as text; Enter/blur commits within the field's theoretical edit bounds (`editMin`/`editMax`, or −3…3 for LoRA weights) and Esc cancels. Typed values may exceed the slider thumb range but never the theoretical limits accepted downstream. Keep the readout hit target ≥ 24×24px with a visible focus ring and monospace digits.
- **Non-drag alternatives:** Dragging must have keyboard/button alternatives (slider arrows/editable readout, layer Move up/down, file picker button) (2.5.7).
- **Reflow & zoom:** Usable at 200% text scale / zoom, 320px reflow, and WCAG text-spacing overrides without clipped text or lost controls (1.4.4, 1.4.10, 1.4.12).
- **Language & status:** Sync `<html lang>` with active locale (`en`/`zh-TW`/`ja`, 3.1.1); announce async status/errors via `role="status"`/`role="alert"` without stealing focus (4.1.3).
- **Motion (SHOULD):** Respect `prefers-reduced-motion` for decorative transitions; keep loading spinners.

### Progressive Disclosure & Signifiers
- **Always visible (MUST):** Primary actions, current mode/model/progress, blocking errors, destructive consequences, required fields, keyboard focus. Never hide essential state in hover-only tooltips or collapsed sections.
- **Collapse or gate by parent (SHOULD):** Advanced/rare parameters and dependent settings (Img2Img strength, ControlNet sub-options, Hires upscaler, Prompt Help) with safe defaults.
- **Hover-only row actions:** Must also reveal on `focus-visible`/`group-focus-within` and have a non-hover path (menu/toolbar).
- **Minimal icons:** Only add an icon when it carries independent meaning or speeds scanning. Do not add decorative pencils next to inputs, redundant counts next to obvious headers, or obscure icon-only buttons.

---

## 4. Microcopy & i18n (`src/i18n.ts`)

1. **All visible and accessible strings (`aria-label`, `title`, `placeholder`) MUST live in `src/i18n.ts`** with matching non-empty keys and identical `{placeholder}` tokens across `en`, `zh-TW`, and `ja`.
2. **Concise phrasing:** Use verb or verb+object for actions (`Save`, `Copy JSON`), nouns/adjectives for status, and problem + next step for errors. Drop helper text that merely repeats the layout.
3. **Ellipsis (MUST):** Always use single-character `…` (U+2026), never `...`.
4. **Parentheses (MUST):** No explanatory asides like `（立即生效）`, `（留空則自動）`, `（維持原尺寸）`. Parentheses are allowed only for:
   - Standalone option markers: `(optional)`, `(built-in / auto)`, `(none)`, `(root)` and `zh-TW`/`ja` equivalents
   - Keyboard shortcuts: `(Ctrl+Z)`
   - CLI flags, filenames, syntax examples, or established aliases: `--circular`, `--vae-tiling`, `sd-server.exe`, `(eyes:1.2)`, `SD1.5 / SDXL`, `Img2Img`, `Seamless`, `Hires`, `ONNX`
   - Short speed/size traits: `fast`, `Fast HD`, `slow`, `快速`, `較慢`, `省顯存`, `-1 = random` / `-1 為隨機` / `-1 = ランダム`
5. **zh-TW terminology (MUST):** Use Taiwan terms in `zh-TW`, never mainland equivalents (`DS-I18N-TERM`):
   `檔案` (not 文件), `資料夾` (not 文件夾), `儲存` (not 保存), `設定` (not 設置), `預設` (not 默認/缺省), `載入` (not 加載), `資料` (not 數據), `資訊` (not 信息), `伺服器` (not 服務器), `網路` (not 網絡), `連接埠` (not 端口), `連結` (not 鏈接), `搜尋` (not 搜索), `選取` (not 選中), `點選` (not 點擊/單擊), `按兩下` (not 雙擊), `拖曳` (not 拖拽), `貼上` (not 粘貼), `復原` (not 撤銷), `使用者` (not 用戶), `建立` (not 創建), `匯出` (not 導出), `匯入` (not 導入), `解析度` (not 分辨率), `高畫質` (not 高清), `品質` (not 質量), `影片` (not 視頻), `軟體` (not 軟件), `硬體` (not 硬件), `快取` (not 緩存), `記憶體` (not 內存), `模組` (not 模塊), `日誌` (not 日志), `當機` (not 崩潰), `偵錯` (not 調試), `圖示` (not 圖標), `選單` (not 菜單), `對話方塊` (not 對話框), `登入` (not 登錄), `意見回饋` (not 反饋), `部落格` (not 博客), `介面` (not 界面), `滑鼠` (not 鼠標).

---

## 5. Design Lint, Exceptions & Verification

```bash
npm run design:lint                               # fail on new violations or hard errors
npm run design:lint -- --list                     # list all current violations
npm run design:lint -- --json                     # machine-readable report
node scripts/design-lint.mjs --update-baseline    # lock in baseline reductions (never grows)
```

### Lint Rules
- **Hard errors (never baseline-able):** `DS-TOKEN-CONTRAST` (tokens/type scale/focus/WCAG contrast), `DS-I18N-KEY` (3-locale parity), `DS-META-EXCEPTION` (valid, unexpired, fully used exceptions; non-growing baseline).
- **Ratcheted rules:** `DS-TOKEN-COLOR`, `DS-TOKEN-HEX`, `DS-TOKEN-RADIUS`, `DS-TOKEN-TYPE`, `DS-TOKEN-SPACE`, `DS-A11Y-FOCUS`, `DS-A11Y-NAME`, `DS-A11Y-DIALOG`, `DS-CONTROL-SWITCH`, `DS-CONTROL-CHECKBOX`, `DS-I18N-PLACEHOLDER`, `DS-I18N-PAREN`, `DS-I18N-TERM`, `DS-I18N-ELLIPSIS`, `DS-I18N-HARDCODED`.
- **Exceptions:** Add entries to `scripts/design-lint-exceptions.json` only for genuine exceptions (e.g. canvas/domain palette colors) with `rule`, `file`, `count`, `reason`, `owner`, `expires` (`YYYY-MM-DD`, ≤90 days), and optional `detailContains`/`issue`. Never use the baseline as an exception mechanism.

### Token Migration Quick Reference

| Legacy pattern | Semantic token |
| --- | --- |
| `bg-[#0e0f12]` / `#0c0d11` / `#0b0c0f` | `bg-canvas` / `bg-sunken` / `bg-inset` |
| `bg-[#12141a]` / `#15171d` / `bg-black/70` | `bg-surface` / `bg-raised` / `bg-scrim` |
| `bg-white/5` hover/active | `hover:bg-state-hover` / `active:bg-state-active` |
| `border-white/8` / interactive borders | `border-line-subtle` / `border-line-control` |
| `rounded` / `md` / `lg` / `xl` / `full` | `rounded-chip` / `control` / `card` / `overlay` / `pill` |
| `text-white` / `zinc-200` / `zinc-400` / `zinc-500` | `text-fg-strong` / `text-fg` / `text-fg-muted` / `text-fg-subtle` (`text-fg-disabled` disabled only) |
| `bg-indigo-500` primary / soft / text | `bg-accent-solid text-fg-on-accent` / `bg-accent-soft` / `text-fg-accent` |
| `red` / `amber` / `emerald` / `sky` status | `danger` / `warning` / `success` / `info` (`text-fg-*`, `bg-*-soft`, `border-line-*`) |
| `outline-none focus:border-*` | Remove `outline-none`; add `ds-focus-ring border-line-control` |

### Runtime & E2E Verification
Drive the real app through the bundled Tauri MCP bridge (`ws://127.0.0.1:9223` `execute_js`, see `scripts/e2e-crop-preview.mjs`); never synthesize OS mouse/keyboard input. Before opening a PR with UI changes:
1. Run `npx tsc --noEmit`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml`, and `npm run design:lint`.
2. Verify affected interactive flows in the real app: focus ring visibility, ≥24×24 hit areas, keyboard navigation (Tab/Enter/Space/Arrows/Esc), accessible names/roles, status/error announcements, same-row toolbar alignment (≤0.5px), and en/zh-TW/ja layout at 100% and enlarged UI scale.
3. Attach assertion outputs and screenshots in chat/PR; never commit scratch screenshots, mockups, or `src-tauri/gen/schemas/*`.
