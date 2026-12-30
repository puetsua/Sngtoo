import { useEffect, useMemo, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { Cpu, Download, FolderOpen, Info, Loader2, Plug, Plus, RefreshCw, RotateCw, Save, Settings, SlidersHorizontal, Trash2 } from "lucide-react";
import { LANGUAGES, previewFilenameTemplate, type LanguageCode, type TranslationDict } from "../i18n";
import { api } from "../api";
import type { AppConfig, DetailerModelsResponse, PreprocessorsStatus, Wd14DownloadProgress } from "../types";
import { Switch } from "./Switch";
import { DraftNumberInput, ModalShell } from "./ui";
import { applyUiScale, normalizeUiScale, UI_SCALE_OPTIONS } from "../utils/uiScale";

export interface UpdateSummary { version: string; body?: string | null }
export type UpdateStatus = "idle" | "checking" | "up_to_date" | "available" | "downloading" | "installing" | "error";
export type SettingsTab = "general" | "paths" | "engine" | "mcp" | "about";

const TEMPLATE_TOKENS = ["{date}", "{seq:5d}", "{seed}", "{model}", "{time}", "{year}", "{month}", "{day}"];
const INPUT_CLS = "ds-focus-ring w-full rounded-control border border-line-control bg-surface px-3 py-2 font-mono text-xs text-fg-strong";
const SELECT_CLS = "ds-focus-ring w-48 rounded-control border border-line-control bg-surface px-3 py-1.5 text-xs text-fg-strong";
const cleanVersion = (v: string) => v.replace(/^v/i, "");

function splitFlagLabel(raw: string): { title: string; flag: string | null } {
  const m = raw.match(/^(.+?)\s*[（(](--[a-z0-9-]+)(?:[，,、]\s*(.+?))?[）)]$/i);
  return m ? { title: m[3] ? `${m[1].trim()} · ${m[3].trim()}` : m[1].trim(), flag: m[2] } : { title: raw, flag: null };
}

function Section({ title, divided, children }: { title?: string; divided?: boolean; children: ReactNode }) {
  return (
    <section className={`rounded-overlay border border-line-subtle bg-canvas ${divided ? "" : "space-y-4 p-4"}`}>
      {title && <div className={divided ? "border-b border-line-subtle px-4 py-3 text-sm font-semibold text-fg-strong" : "text-sm font-semibold text-fg-strong"}>{title}</div>}
      {divided ? <div className="divide-y divide-line-subtle">{children}</div> : children}
    </section>
  );
}

function ModelAssetSection({
  title, items, dir, onOpenDir, t,
}: {
  title: string;
  items: { key: string; name: string; sub: ReactNode; installed: boolean; url?: string; manualText?: string; onDownload?: () => void; busy?: boolean; disabled?: boolean; progress?: number | null; progressLabel?: string }[];
  dir: string;
  onOpenDir: () => void;
  t: TranslationDict;
}) {
  return (
    <section className="rounded-overlay border border-line-subtle bg-canvas">
      <div className="border-b border-line-subtle px-4 py-3 text-sm font-semibold text-fg-strong">{title}</div>
      <div className="divide-y divide-line-subtle">
        {items.map((item) => (
          <div key={item.key} className="px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm text-fg">{item.name}</div>
                <div className="mt-0.5 truncate text-xs text-fg-subtle">{item.sub}</div>
              </div>
              {item.installed ? (
                <span className="shrink-0 text-xs text-fg-success">{t.prepInstalled}</span>
              ) : item.onDownload ? (
                <button type="button" aria-busy={item.busy || undefined} disabled={item.busy || item.disabled} onClick={item.onDownload} className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-control border border-line-warning bg-warning-soft px-2 py-1 text-xs font-medium text-fg-warning transition hover:bg-state-hover disabled:opacity-50">
                  {item.busy ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <Download aria-hidden="true" className="h-3 w-3" />}{t.prepDownload}
                </button>
              ) : item.url ? (
                <button type="button" onClick={() => void api.openExternalUrl(item.url!)} className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-control border border-line-warning bg-warning-soft px-2 py-1 text-xs font-medium text-fg-warning transition hover:bg-state-hover">
                  <Download aria-hidden="true" className="h-3 w-3" />{t.prepDownload}
                </button>
              ) : (
                <span className="shrink-0 text-right text-2xs text-fg-subtle">{item.manualText}</span>
              )}
            </div>
            {item.busy && (
              <div className="mt-2 space-y-1">
                {item.progressLabel && <div role="status" className="text-2xs text-fg-muted">{item.progressLabel}</div>}
                <div className="flex items-center gap-2">
                  <div
                    role="progressbar"
                    aria-label={item.progressLabel ?? item.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={item.progress ?? undefined}
                    className="h-1.5 flex-1 overflow-hidden rounded-pill bg-state-active"
                  >
                    <div className="h-full bg-accent transition-all" style={{ width: `${Math.max(4, item.progress ?? 12)}%` }} />
                  </div>
                  {item.progress !== null && item.progress !== undefined && (
                    <span className="shrink-0 font-mono text-2xs text-fg-accent">{item.progress}%</span>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-line-subtle bg-sunken px-4 py-2.5">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted">{dir}</span>
        <button type="button" onClick={onOpenDir} className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-control border border-line-control bg-state-hover px-2 py-1 text-xs text-fg transition hover:bg-state-active">
          <FolderOpen aria-hidden="true" className="h-3 w-3" />{t.prepOpenFolder}
        </button>
      </div>
    </section>
  );
}

export function SettingsModal({
  config, t, initialTab = "general", preprocessorsReady, onRefreshPreprocessors, detailerModels, onRefreshDetailerModels,
  onRefreshCatalog,
  appVersion, devBuild = false, updateStatus, updateInfo, updateProgress, updateError, onCheckUpdate, onInstallUpdate, onClose, onSave,
}: {
  config: AppConfig; t: TranslationDict; initialTab?: SettingsTab;
  preprocessorsReady?: PreprocessorsStatus;
  onRefreshPreprocessors?: () => void | Promise<void>;
  detailerModels?: DetailerModelsResponse | null;
  onRefreshDetailerModels?: () => void | Promise<void>;
  onRefreshCatalog?: () => Promise<void>;
  appVersion: string; devBuild?: boolean; updateStatus: UpdateStatus; updateInfo: UpdateSummary | null;
  updateProgress: number | null; updateError: string | null;
  onCheckUpdate: () => Promise<void>; onInstallUpdate: () => Promise<void>;
  onClose: () => void; onSave: (config: AppConfig, restart: boolean) => Promise<void>;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<AppConfig>({
    ...config, modelDirs: [...config.modelDirs], extraArgs: [...config.extraArgs],
    filenameTemplate: config.filenameTemplate || "{date}/{seq:5d}_{seed}",
    language: config.language || "en", uiScale: normalizeUiScale(config.uiScale),
  });
  const [newDir, setNewDir] = useState("");
  const [extraText, setExtraText] = useState(config.extraArgs.join(" "));
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taesdModels, setTaesdModels] = useState<{ dir: string; models: { id: string; name: string; file: string; installed: boolean }[] } | null>(null);
  const [taesdDownloadingId, setTaesdDownloadingId] = useState<string | null>(null);
  const [wd14Downloading, setWd14Downloading] = useState(false);
  const [wd14Progress, setWd14Progress] = useState<number | null>(null);

  const refreshTaesdModels = async () => {
    try { setTaesdModels(await api.getTaesdModels()); } catch { /* ignore */ }
  };

  const taesdBusy = taesdDownloadingId !== null;
  const assetBusy = taesdBusy || wd14Downloading;

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listen<Wd14DownloadProgress>("wd14-download-progress", (ev) => {
      const p = ev.payload;
      if (!p) return;
      if (p.file === "csv") setWd14Progress(p.percent != null ? Math.min(2, Math.round(p.percent * 0.02)) : null);
      else setWd14Progress(p.percent != null ? Math.min(100, Math.max(2, Math.round(2 + p.percent * 0.98))) : null);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const downloadWd14Model = async () => {
    if (assetBusy) return;
    setWd14Downloading(true);
    setWd14Progress(0);
    setError(null);
    try {
      await api.downloadWd14Model();
      await onRefreshPreprocessors?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(`${t.wd14DownloadFailed}: ${msg}`);
    } finally {
      setWd14Downloading(false);
      setWd14Progress(null);
    }
  };
  const formatTaesdError = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (/^HTTP \d+/.test(msg)) return t.taesdErrHttp;
    if (/exceeds the size limit/i.test(msg)) return t.taesdErrTooLarge;
    if (/unexpectedly small|not a valid|No tensors|pickle|ZIP|Skipped/i.test(msg)) return t.taesdErrInvalid;
    if (/Unknown TAESD model/i.test(msg)) return t.taesdErrUnknown;
    if (/TAESD download (request )?failed/i.test(msg)) return t.taesdErrNetwork;
    return t.taesdDownloadFailed;
  };
  const downloadTaesdModel = async (id: string) => {
    if (assetBusy) return;
    if (!taesdModels?.dir) { setError(t.noModelFolder); return; }
    setTaesdDownloadingId(id); setError(null);
    try {
      await api.downloadTaesdModel(id);
      try {
        if (onRefreshCatalog) await onRefreshCatalog(); else await api.refreshCatalog();
        await refreshTaesdModels();
      } catch { setError(t.taesdRefreshFailed); }
    } catch (e) { setError(formatTaesdError(e)); }
    finally { setTaesdDownloadingId(null); }
  };

  useEffect(() => {
    const refresh = () => { if (tab === "paths") { void onRefreshPreprocessors?.(); void onRefreshDetailerModels?.(); void refreshTaesdModels(); } };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [tab, onRefreshPreprocessors, onRefreshDetailerModels]);

  useEffect(() => { applyUiScale(draft.uiScale); }, [draft.uiScale]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving && !assetBusy) { if (confirmRestart) setConfirmRestart(false); else onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, assetBusy, confirmRestart, onClose]);

  const parsedExtra = useMemo(() => extraText.split(/\s+/).map((s) => s.trim()).filter(Boolean), [extraText]);
  const needsEngineRestart = useMemo(() => (
    draft.engineDir !== config.engineDir || draft.upscalerDir !== config.upscalerDir ||
    (draft.embdDir ?? "") !== (config.embdDir ?? "") ||
    (draft.loraDir ?? "") !== (config.loraDir ?? "") ||
    (draft.taesdDir ?? "") !== (config.taesdDir ?? "") ||
    draft.port !== config.port ||
    draft.flashAttn !== config.flashAttn || draft.offloadToCpu !== config.offloadToCpu ||
    draft.vaeOnCpu !== config.vaeOnCpu || draft.clipOnCpu !== config.clipOnCpu ||
    Boolean(draft.vaeTiling) !== Boolean(config.vaeTiling) ||
    JSON.stringify(draft.modelDirs) !== JSON.stringify(config.modelDirs) ||
    JSON.stringify(parsedExtra) !== JSON.stringify(config.extraArgs)
  ), [config, draft, parsedExtra]);

  const commitSave = async (restart: boolean) => {
    setSaving(true); setRestarting(restart); setError(null);
    try { await onSave({ ...draft, extraArgs: parsedExtra }, restart); onClose(); }
    catch (e) { setError(String(e)); setConfirmRestart(false); }
    finally { setSaving(false); setRestarting(false); }
  };

  const addDir = () => {
    const trimmed = newDir.trim();
    if (trimmed && !draft.modelDirs.includes(trimmed)) setDraft({ ...draft, modelDirs: [...draft.modelDirs, trimmed] });
    setNewDir("");
  };

  const navItems: { id: SettingsTab; label: string; icon: typeof Settings; dot?: boolean }[] = [
    { id: "general", label: t.settingsTabGeneral, icon: SlidersHorizontal },
    { id: "paths", label: t.settingsTabPaths, icon: FolderOpen },
    { id: "engine", label: t.settingsTabEngine, icon: Cpu },
    { id: "mcp", label: t.settingsTabMcp, icon: Plug },
    { id: "about", label: t.settingsTabAbout, icon: Info, dot: updateStatus === "available" },
  ];

  const engineToggles: [keyof AppConfig, string][] = [
    ["flashAttn", t.flashAttn], ["offloadToCpu", t.offloadCpu],
    ["vaeOnCpu", t.vaeCpu], ["clipOnCpu", t.clipCpu], ["vaeTiling", t.vaeTilingSetting],
  ];

  return (
    <ModalShell
      title={t.settingsTitle}
      icon={<Settings aria-hidden="true" className="h-icon-md w-icon-md text-fg-accent" />}
      closeLabel={t.close}
      closeDisabled={saving || assetBusy}
      onClose={() => !saving && !assetBusy && onClose()}
      backdropDismiss={!saving && !assetBusy}
      widthClass="w-[920px]"
      maxHeightClass="relative h-[680px] max-h-[88vh] overflow-hidden"
      footer={
        <>
          <button type="button" disabled={saving || assetBusy} onClick={onClose} className="ds-focus-ring rounded-control px-3.5 py-1.5 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg-strong disabled:opacity-50">{t.cancel}</button>
          <button type="button" disabled={saving || assetBusy} onClick={() => needsEngineRestart ? setConfirmRestart(true) : void commitSave(false)} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-4 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover active:bg-accent-solid-active disabled:opacity-50">
            {saving ? <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" /> : <Save aria-hidden="true" className="h-icon-sm w-icon-sm" />}
            {t.saveOnly}
          </button>
        </>
      }
    >
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[176px] shrink-0 flex-col border-r border-line-subtle bg-sunken p-3">
          <div className="space-y-1">
            {navItems.map(({ id, label, icon: Icon, dot }) => (
              <button key={id} type="button" onClick={() => setTab(id)} className={`ds-focus-ring flex w-full items-center gap-2.5 rounded-card px-3 py-2 text-left text-sm font-medium transition ${tab === id ? "border border-line-accent bg-accent-soft text-fg-strong" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}>
                <Icon aria-hidden="true" className={`h-icon-md w-icon-md shrink-0 ${tab === id ? "text-fg-accent" : "text-fg-subtle"}`} />
                <span className="flex-1 truncate">{label}</span>
                {dot && <span className="h-2 w-2 shrink-0 rounded-pill bg-success" />}
              </button>
            ))}
          </div>
        </nav>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {error && <div role="alert" className="mb-4 rounded-card border border-line-danger bg-danger-soft px-3.5 py-2.5 text-xs text-fg-danger">{error}</div>}

          {tab === "general" && (
            <div className="space-y-5">
              <Section title={t.settingsAppearance} divided>
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <label htmlFor="settings-language" className="text-sm text-fg">{t.languageLabel}</label>
                  <select id="settings-language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as LanguageCode })} className={SELECT_CLS}>
                    {LANGUAGES.map((l) => <option key={l.code} value={l.code} className="bg-surface text-fg-strong">{l.label}</option>)}
                  </select>
                </div>
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <label htmlFor="settings-ui-scale" className="text-sm text-fg">{t.uiScaleLabel}</label>
                  <select id="settings-ui-scale" value={String(normalizeUiScale(draft.uiScale))} onChange={(e) => setDraft({ ...draft, uiScale: Number(e.target.value) })} className={SELECT_CLS}>
                    {UI_SCALE_OPTIONS.map((s) => <option key={s} value={String(s)} className="bg-surface text-fg-strong">{Math.round(s * 100)}%</option>)}
                  </select>
                </div>
              </Section>

              <Section title={t.settingsStartup} divided>
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="text-sm text-fg">{t.restoreSessionOnLaunch}</div>
                  <Switch checked={draft.restoreSessionOnLaunch !== false} onChange={(v) => setDraft({ ...draft, restoreSessionOnLaunch: v })} label={t.restoreSessionOnLaunch} />
                </div>
              </Section>

              <Section title={t.settingsCivitai} divided>
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-sm text-fg">{t.civitaiEnabledLabel}</div>
                    <div className="mt-0.5 text-xs text-fg-subtle">{t.civitaiEnabledHint}</div>
                  </div>
                  <Switch checked={draft.civitaiEnabled !== false} onChange={(v) => setDraft({ ...draft, civitaiEnabled: v })} label={t.civitaiEnabledLabel} />
                </div>
              </Section>

              <Section title={t.settingsOutput}>
                <div>
                  <label htmlFor="settings-output-dir" className="mb-1.5 block text-xs font-medium text-fg-muted">{t.outputDirLabel}</label>
                  <input id="settings-output-dir" value={draft.outputDir} onChange={(e) => setDraft({ ...draft, outputDir: e.target.value })} className={INPUT_CLS} />
                </div>
                <div className="space-y-2">
                  <label htmlFor="settings-filename-tpl" className="block text-xs font-medium text-fg-muted">{t.filenameTemplateLabel}</label>
                  <input id="settings-filename-tpl" value={draft.filenameTemplate} onChange={(e) => setDraft({ ...draft, filenameTemplate: e.target.value })} className={INPUT_CLS} />
                  <div className="flex flex-wrap gap-1.5">
                    {TEMPLATE_TOKENS.map((tok) => (
                      <button key={tok} type="button" onClick={() => setDraft((p) => ({ ...p, filenameTemplate: p.filenameTemplate ? `${p.filenameTemplate}_${tok}` : tok }))} className="ds-focus-ring rounded-control border border-line-control bg-state-hover px-2 py-0.5 font-mono text-xs text-fg transition hover:border-line-accent hover:text-fg-accent">
                        {tok}
                      </button>
                    ))}
                  </div>
                  <div className="rounded-control border border-line-subtle bg-surface px-3 py-1.5 text-xs text-fg-muted">
                    {t.filenamePreview}: <span className="font-mono text-fg-accent">{previewFilenameTemplate(draft.filenameTemplate)}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4 border-t border-line-subtle pt-3.5">
                  <div className="min-w-0">
                    <div className="text-sm text-fg">{t.saveIntermediateImages}</div>
                    <div className="mt-0.5 text-xs text-fg-subtle">{t.saveIntermediateImagesHint}</div>
                  </div>
                  <Switch checked={Boolean(draft.saveIntermediateImages)} onChange={(v) => setDraft({ ...draft, saveIntermediateImages: v })} label={t.saveIntermediateImages} />
                </div>
              </Section>
            </div>
          )}

          {tab === "paths" && (
            <div className="space-y-5">
              <ModelAssetSection
                title={t.settingsPreprocessors} t={t}
                dir={preprocessorsReady?.dir || `${draft.engineDir}\\preprocessors`}
                onOpenDir={() => void api.openPreprocessorsFolder()}
                items={[
                  { key: "rmbg", name: t.prepRmbg, sub: <>RMBG-1.4 · <span className="font-mono">rmbg.onnx</span></>, installed: Boolean(preprocessorsReady?.rmbg), url: "https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model.onnx" },
                  { key: "depth", name: t.prepDepthName, sub: <>Depth Anything Small · <span className="font-mono">depth_anything_small.onnx</span></>, installed: Boolean(preprocessorsReady?.depth), url: "https://huggingface.co/yuvraj108c/Depth-Anything-Onnx/resolve/main/depth_anything_vits14.onnx" },
                  {
                    key: "wd14",
                    name: t.prepWd14Name,
                    sub: <>WD ViT Tagger v3 · <span className="font-mono">wd14_tagger.onnx</span> + <span className="font-mono">wd14_tagger.csv</span></>,
                    installed: Boolean(preprocessorsReady?.wd14),
                    onDownload: () => void downloadWd14Model(),
                    busy: wd14Downloading,
                    disabled: taesdBusy,
                    progress: wd14Progress,
                    progressLabel: t.wd14Downloading,
                  },
                ]}
              />
              <ModelAssetSection
                title={t.settingsDetailerModels} t={t}
                dir={detailerModels?.dir || `${draft.engineDir}\\detectors`}
                onOpenDir={() => void api.openDetectorsFolder()}
                items={(detailerModels?.models ?? []).map((m) => ({
                  key: m.id, name: m.name, installed: m.installed, url: m.url || undefined, manualText: t.detailerManualDownload,
                  sub: <>{m.kind === "face" ? t.faceFix : t.handFix} · <span className="font-mono">{m.file}</span>{m.requires && <> + <span className="font-mono">{m.requires}</span></>}</>,
                }))}
              />
              <ModelAssetSection
                title={t.settingsTaesdModels} t={t}
                dir={taesdModels?.dir || (draft.modelDirs[0] ? `${draft.modelDirs[0]}/vae_approx` : "—")}
                onOpenDir={() => {
                  if (!taesdModels?.dir) { setError(t.noModelFolder); return; }
                  void api.openTaesdFolder().catch(() => setError(t.taesdFolderFailed));
                }}
                items={(taesdModels?.models ?? []).map((m) => ({
                  key: m.id, name: m.id === "wan" ? t.taesdWanName : m.name, installed: m.installed,
                  busy: taesdDownloadingId === m.id, disabled: assetBusy && taesdDownloadingId !== m.id, onDownload: () => void downloadTaesdModel(m.id),
                  sub: <>{m.id === "wan" && <>Anima · Qwen Image · </>}<span className="font-mono">{m.file}</span></>,
                }))}
              />

              <Section title={t.modelDirsLabel}>
                <div className="space-y-2">
                  {draft.modelDirs.map((dir, i) => (
                    <div key={dir + i} className="flex items-center gap-2 rounded-card border border-line-subtle bg-surface px-3 py-2 text-xs text-fg">
                      <span className="flex-1 truncate font-mono">{dir}</span>
                      <button type="button" aria-label={t.delete} onClick={() => setDraft({ ...draft, modelDirs: draft.modelDirs.filter((_, idx) => idx !== i) })} className="ds-focus-ring rounded-chip p-1 text-fg-subtle transition hover:bg-danger-soft hover:text-fg-danger">
                        <Trash2 aria-hidden="true" className="h-icon-sm w-icon-sm" />
                      </button>
                    </div>
                  ))}
                  <div className="flex gap-2">
                    <input aria-label={t.modelDirsLabel} value={newDir} onChange={(e) => setNewDir(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addDir()} className={INPUT_CLS} />
                    <button type="button" onClick={addDir} className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-control border border-line-control bg-state-hover px-3 py-2 text-xs font-medium text-fg transition hover:bg-state-active">
                      <Plus aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.add}
                    </button>
                  </div>
                </div>
              </Section>

              <Section>
                {([
                  ["upscalerDir", t.upscalerDirLabel, draft.upscalerDir, t.autoDetectPlaceholder],
                  ["embdDir", t.embdDirLabel, draft.embdDir ?? "", t.autoDetectPlaceholder],
                  ["loraDir", t.loraDirLabel, draft.loraDir ?? "", t.autoDetectPlaceholder],
                  ["taesdDir", t.taesdDirLabel, draft.taesdDir ?? "", taesdModels?.dir || t.autoDetectPlaceholder],
                  ["detectorsDir", t.detectorsDirLabel, draft.detectorsDir ?? "", detailerModels?.dir || `${draft.engineDir}\\detectors`],
                  ["preprocessorsDir", t.preprocessorsDirLabel, draft.preprocessorsDir ?? "", preprocessorsReady?.dir || `${draft.engineDir}\\preprocessors`],
                  ["engineDir", t.engineDirLabel, draft.engineDir, ""],
                ] as const).map(([key, label, val, placeholder]) => (
                  <div key={key}>
                    <label htmlFor={`settings-${key}`} className="mb-1.5 block text-xs font-medium text-fg-muted">{label}</label>
                    <input id={`settings-${key}`} value={val} placeholder={placeholder} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className={INPUT_CLS} />
                  </div>
                ))}
              </Section>
            </div>
          )}

          {tab === "engine" && (
            <div className="space-y-5">
              <Section title={t.settingsPerformance} divided>
                {engineToggles.map(([key, rawLabel]) => {
                  const { title, flag } = splitFlagLabel(rawLabel);
                  const checked = Boolean(draft[key]);
                  return (
                    <div key={key} onClick={() => setDraft({ ...draft, [key]: !checked })} className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition hover:bg-state-hover">
                      <div className="min-w-0">
                        <div className="text-sm text-fg">{title}</div>
                        {flag && <span className="mt-0.5 inline-block font-mono text-xs text-fg-subtle">{flag}</span>}
                      </div>
                      <div onClick={(e) => e.stopPropagation()}><Switch checked={checked} onChange={(v) => setDraft({ ...draft, [key]: v })} label={title} /></div>
                    </div>
                  );
                })}
                <div onClick={() => setDraft({ ...draft, unloadOnModelSwitch: !(draft.unloadOnModelSwitch ?? true) })} className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition hover:bg-state-hover">
                  <div className="min-w-0">
                    <div className="text-sm text-fg">{t.unloadOnModelSwitch}</div>
                    <div className="mt-0.5 text-xs text-fg-subtle">{t.unloadOnModelSwitchHint}</div>
                  </div>
                  <div onClick={(e) => e.stopPropagation()}><Switch checked={draft.unloadOnModelSwitch ?? true} onChange={(v) => setDraft({ ...draft, unloadOnModelSwitch: v })} label={t.unloadOnModelSwitch} /></div>
                </div>
              </Section>
              <Section title={t.settingsAdvancedEngine}>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-fg-muted">{t.enginePort}</label>
                    <DraftNumberInput value={draft.port} min={1} max={65535} ariaLabel={t.enginePort} onChange={(port) => setDraft({ ...draft, port })} className={INPUT_CLS} />
                  </div>
                  <div className="col-span-2">
                    <label htmlFor="settings-extra-cli" className="mb-1.5 block text-xs font-medium text-fg-muted">{t.extraCliFlags}</label>
                    <input id="settings-extra-cli" value={extraText} onChange={(e) => setExtraText(e.target.value)} className={INPUT_CLS} />
                  </div>
                </div>
              </Section>
            </div>
          )}

          {tab === "mcp" && (
            <Section>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-fg-strong">{t.mcpServer}</h3>
                  <p className="mt-0.5 text-xs text-fg-subtle">{t.mcpToggleHint}</p>
                </div>
                <Switch checked={draft.mcpEnabled} onChange={(mcpEnabled) => { setDraft((d) => ({ ...d, mcpEnabled })); setError(null); }} label={t.enableMcp} />
              </div>
              <div className={`grid grid-cols-3 items-end gap-3 transition ${draft.mcpEnabled ? "opacity-100" : "pointer-events-none opacity-45"}`}>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-fg-muted">{t.mcpPort}</label>
                  <DraftNumberInput value={draft.mcpPort} min={1} max={65535} ariaLabel={t.mcpPort} onChange={(mcpPort) => setDraft({ ...draft, mcpPort })} className={INPUT_CLS} />
                </div>
                <div className="col-span-2 rounded-control border border-line-subtle bg-surface px-3 py-2 font-mono text-xs text-fg-muted">
                  http://127.0.0.1:{draft.mcpPort}/mcp
                </div>
              </div>
            </Section>
          )}

          {tab === "about" && (
            <div className="space-y-5">
              <section className="flex items-center gap-4 rounded-overlay border border-line-subtle bg-canvas p-5">
                <img src="/sngtoo-icon.svg" alt="Sngtoo" className="h-12 w-12 shrink-0 rounded-overlay shadow-md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2.5">
                    <h3 className="text-base font-semibold text-fg-strong">Sngtoo</h3>
                    <span className="font-mono text-xs text-fg-muted">{cleanVersion(appVersion || "0.2.0")}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-fg-muted">{t.aboutTagline}</p>
                </div>
              </section>

              <Section>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-fg-strong">{t.appUpdatesTitle}</h3>
                  {!devBuild && (
                  <div className="flex items-center gap-2">
                    {updateStatus === "available" && updateInfo && (
                      <button type="button" onClick={onInstallUpdate} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3 py-1.5 text-xs font-medium text-fg-on-accent hover:bg-accent-solid-hover">
                        <Download aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.installAndRestart}
                      </button>
                    )}
                    <button type="button" disabled={updateStatus === "checking" || updateStatus === "downloading" || updateStatus === "installing"} onClick={onCheckUpdate} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control border border-line-control bg-state-hover px-3 py-1.5 text-xs font-medium text-fg hover:bg-state-active disabled:opacity-50">
                      {updateStatus === "checking" ? <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" /> : <RefreshCw aria-hidden="true" className="h-icon-sm w-icon-sm" />}
                      {updateStatus === "checking" ? t.checkingUpdates : t.checkForUpdates}
                    </button>
                  </div>
                  )}
                </div>
                {devBuild && <div className="text-xs text-fg-muted">{t.devBuildUpdatesDisabled}</div>}
                {!devBuild && updateStatus === "up_to_date" && <div role="status" className="text-xs text-fg-success">{t.upToDate}</div>}
                {!devBuild && updateStatus === "available" && updateInfo && (
                  <div className="rounded-card border border-line-success bg-success-soft p-3 text-xs text-fg-success">
                    <div className="font-medium">{t.updateAvailable}: {cleanVersion(updateInfo.version)}</div>
                    {updateInfo.body && <div className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-fg">{updateInfo.body}</div>}
                  </div>
                )}
                {(updateStatus === "downloading" || updateStatus === "installing") && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs text-fg-accent">
                      <span>{updateStatus === "installing" ? t.installingUpdate : t.downloadingUpdate}</span>
                      {updateProgress !== null && <span className="font-mono">{updateProgress}%</span>}
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-pill bg-state-active">
                      <div className="h-full bg-accent transition-all" style={{ width: `${updateStatus === "installing" ? 100 : updateProgress ?? 20}%` }} />
                    </div>
                  </div>
                )}
                {updateStatus === "error" && updateError && (
                  <div role="alert" className="rounded-card border border-line-danger bg-danger-soft px-3 py-2 text-xs text-fg-danger">{t.updateCheckFailed}: {updateError}</div>
                )}
              </Section>
            </div>
          )}
        </div>
      </div>

      {confirmRestart && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-scrim backdrop-blur-xs">
          <div role="alertdialog" aria-modal="true" aria-label={t.restartPromptTitle} className="w-[420px] max-w-[90%] rounded-overlay border border-line-strong bg-raised p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-fg-strong">{t.restartPromptTitle}</h3>
            <p className="mt-2 text-xs leading-relaxed text-fg-muted">{t.restartPromptDesc}</p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button type="button" disabled={saving} onClick={() => setConfirmRestart(false)} className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg-strong disabled:opacity-50">{t.cancel}</button>
              <button type="button" disabled={saving} onClick={() => void commitSave(false)} className="ds-focus-ring rounded-control border border-line-control bg-state-hover px-3 py-1.5 text-xs font-medium text-fg transition hover:bg-state-active disabled:opacity-50">{t.restartLater}</button>
              <button type="button" disabled={saving} onClick={() => void commitSave(true)} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover disabled:opacity-50">
                <RotateCw aria-hidden="true" className={`h-icon-sm w-icon-sm ${restarting ? "animate-spin" : ""}`} />
                {restarting ? t.restarting : t.restartNow}
              </button>
            </div>
          </div>
        </div>
      )}
    </ModalShell>
  );
}
