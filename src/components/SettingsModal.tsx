import { useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Download,
  FolderOpen,
  Info,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  LANGUAGES,
  previewFilenameTemplate,
  type LanguageCode,
  type TranslationDict,
} from "../i18n";
import { api } from "../api";
import type { AppConfig, DetailerModelsResponse } from "../types";
import {
  applyUiScale,
  normalizeUiScale,
  UI_SCALE_OPTIONS,
} from "../utils/uiScale";

export interface UpdateSummary {
  version: string;
  body?: string | null;
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "installing"
  | "error";

interface Props {
  config: AppConfig;
  t: TranslationDict;
  initialTab?: SettingsTab;
  preprocessorsReady?: {
    rmbg: boolean;
    depth: boolean;
    dir: string;
  };
  onRefreshPreprocessors?: () => void | Promise<void>;
  detailerModels?: DetailerModelsResponse | null;
  onRefreshDetailerModels?: () => void | Promise<void>;
  appVersion: string;
  updateStatus: UpdateStatus;
  updateInfo: UpdateSummary | null;
  updateProgress: number | null;
  updateError: string | null;
  onCheckUpdate: () => Promise<void>;
  onInstallUpdate: () => Promise<void>;
  onClose: () => void;
  onSave: (config: AppConfig, restart: boolean) => Promise<void>;
}

export type SettingsTab = "general" | "paths" | "engine" | "mcp" | "about";

const TEMPLATE_TOKENS = [
  "{date}",
  "{seq:5d}",
  "{seed}",
  "{model}",
  "{time}",
  "{year}",
  "{month}",
  "{day}",
];

function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-60 ${
        checked ? "bg-indigo-500" : "bg-zinc-700"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition ${
          checked ? "translate-x-4.5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

/** Splits an i18n flag label like `Flash Attention (--diffusion-fa)` into title + optional CLI flag badge. */
function splitFlagLabel(raw: string): { title: string; flag: string | null } {
  const m = raw.match(/^(.+?)\s*[（(](--[a-z0-9-]+)(?:[，,、]\s*(.+?))?[）)]$/i);
  if (!m) return { title: raw, flag: null };
  const title = m[3] ? `${m[1].trim()} · ${m[3].trim()}` : m[1].trim();
  return { title, flag: m[2] };
}

function cleanVersion(v: string): string {
  return v.replace(/^v/i, "");
}

// Port input keeps a local text draft while typing (so the field can be
// cleared); the value is validated/clamped to 1..65535 only on blur/Enter.
function PortInput({
  value,
  disabled,
  onCommit,
  className,
}: {
  value: number;
  disabled?: boolean;
  onCommit: (v: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const n = Number(text);
    if (Number.isFinite(n) && text.trim() !== "") {
      onCommit(Math.min(65535, Math.max(1, Math.round(n))));
    }
    setDraft(null);
  };
  return (
    <input
      type="number"
      min={1}
      max={65535}
      step={1}
      disabled={disabled}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") setDraft(null);
      }}
      className={className}
    />
  );
}

export function SettingsModal({
  config,
  t,
  initialTab = "general",
  preprocessorsReady,
  onRefreshPreprocessors,
  detailerModels,
  onRefreshDetailerModels,
  appVersion,
  updateStatus,
  updateInfo,
  updateProgress,
  updateError,
  onCheckUpdate,
  onInstallUpdate,
  onClose,
  onSave,
}: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    if (tab === "paths") {
      void onRefreshPreprocessors?.();
      void onRefreshDetailerModels?.();
    }
  }, [tab, onRefreshPreprocessors, onRefreshDetailerModels]);

  useEffect(() => {
    const onFocus = () => {
      if (tab === "paths") {
        void onRefreshPreprocessors?.();
        void onRefreshDetailerModels?.();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [tab, onRefreshPreprocessors, onRefreshDetailerModels]);
  const [draft, setDraft] = useState<AppConfig>({
    ...config,
    modelDirs: [...config.modelDirs],
    extraArgs: [...config.extraArgs],
    filenameTemplate: config.filenameTemplate || "{date}/{seq:5d}_{seed}",
    language: config.language || "en",
    uiScale: normalizeUiScale(config.uiScale),
  });
  const [newDir, setNewDir] = useState("");
  const [extraText, setExtraText] = useState(config.extraArgs.join(" "));
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live-preview the text size while the modal is open; App re-applies the
  // saved value when the modal closes.
  useEffect(() => {
    applyUiScale(draft.uiScale);
  }, [draft.uiScale]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        if (confirmRestart) {
          setConfirmRestart(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, confirmRestart, onClose]);

  const needsEngineRestart = useMemo(() => {
    const parsedExtra = extraText
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return (
      draft.engineDir !== config.engineDir ||
      draft.upscalerDir !== config.upscalerDir ||
      (draft.embdDir ?? "") !== (config.embdDir ?? "") ||
      draft.port !== config.port ||
      draft.flashAttn !== config.flashAttn ||
      draft.offloadToCpu !== config.offloadToCpu ||
      draft.vaeOnCpu !== config.vaeOnCpu ||
      draft.clipOnCpu !== config.clipOnCpu ||
      Boolean(draft.vaeTiling) !== Boolean(config.vaeTiling) ||
      JSON.stringify(draft.modelDirs) !== JSON.stringify(config.modelDirs) ||
      JSON.stringify(parsedExtra) !== JSON.stringify(config.extraArgs)
    );
  }, [config, draft, extraText]);

  const addDir = () => {
    const trimmed = newDir.trim();
    if (!trimmed) return;
    if (!draft.modelDirs.includes(trimmed)) {
      setDraft({ ...draft, modelDirs: [...draft.modelDirs, trimmed] });
    }
    setNewDir("");
  };

  const removeDir = (idx: number) => {
    setDraft({
      ...draft,
      modelDirs: draft.modelDirs.filter((_, i) => i !== idx),
    });
  };

  const commitSave = async (restart: boolean) => {
    setSaving(true);
    setRestarting(restart);
    setError(null);
    try {
      const parsedExtra = extraText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await onSave({ ...draft, extraArgs: parsedExtra }, restart);
      onClose();
    } catch (e) {
      setError(String(e));
      setConfirmRestart(false);
    } finally {
      setSaving(false);
      setRestarting(false);
    }
  };

  // Draft-only: like every other Settings field, the MCP toggle is applied
  // on Save (App syncs it to the server in onSave); Cancel discards it.
  const toggleMcpEnabled = (next: boolean) => {
    setDraft((d) => ({ ...d, mcpEnabled: next }));
    setError(null);
  };

  const onSaveClick = () => {
    if (needsEngineRestart) {
      setConfirmRestart(true);
    } else {
      void commitSave(false);
    }
  };

  const appendToken = (tok: string) => {
    setDraft((prev) => ({
      ...prev,
      filenameTemplate: prev.filenameTemplate
        ? `${prev.filenameTemplate}_${tok}`
        : tok,
    }));
  };

  const navItems: {
    id: SettingsTab;
    label: string;
    icon: typeof Settings;
    dot?: boolean;
  }[] = [
    { id: "general", label: t.settingsTabGeneral, icon: SlidersHorizontal },
    { id: "paths", label: t.settingsTabPaths, icon: FolderOpen },
    { id: "engine", label: t.settingsTabEngine, icon: Cpu },
    { id: "mcp", label: t.settingsTabMcp, icon: Plug },
    {
      id: "about",
      label: t.settingsTabAbout,
      icon: Info,
      dot: updateStatus === "available",
    },
  ];

  const engineToggles = [
    {
      key: "flashAttn",
      label: t.flashAttn,
      checked: draft.flashAttn,
      onChange: (v: boolean) => setDraft({ ...draft, flashAttn: v }),
    },
    {
      key: "offloadToCpu",
      label: t.offloadCpu,
      checked: draft.offloadToCpu,
      onChange: (v: boolean) => setDraft({ ...draft, offloadToCpu: v }),
    },
    {
      key: "vaeOnCpu",
      label: t.vaeCpu,
      checked: draft.vaeOnCpu,
      onChange: (v: boolean) => setDraft({ ...draft, vaeOnCpu: v }),
    },
    {
      key: "clipOnCpu",
      label: t.clipCpu,
      checked: draft.clipOnCpu,
      onChange: (v: boolean) => setDraft({ ...draft, clipOnCpu: v }),
    },
    {
      key: "vaeTiling",
      label: t.vaeTilingSetting,
      checked: Boolean(draft.vaeTiling),
      onChange: (v: boolean) => setDraft({ ...draft, vaeTiling: v }),
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs"
      onClick={() => !saving && onClose()}
    >
      <div
        className="relative flex h-[560px] max-h-[88vh] w-[760px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#14161c] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/8 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-indigo-400" />
            <h2 className="text-base font-semibold text-white">
              {t.settingsTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="rounded-md p-1 text-zinc-400 transition hover:bg-white/5 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-column Body */}
        <div className="flex min-h-0 flex-1">
          {/* Left Category Sidebar */}
          <nav className="flex w-[176px] shrink-0 flex-col border-r border-white/8 bg-[#101218] p-3">
            <div className="space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition ${
                      active
                        ? "bg-indigo-500/20 text-white ring-1 ring-indigo-400/35"
                        : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-indigo-300" : "text-zinc-500"
                      }`}
                    />
                    <span className="flex-1 truncate">{item.label}</span>
                    {item.dot && (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Right Content Pane */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {error && (
              <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            {/* TAB 1: General */}
            {tab === "general" && (
              <div className="space-y-5">
                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsAppearance}
                  </div>
                  <div className="divide-y divide-white/6">
                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                      <label
                        htmlFor="settings-language"
                        className="text-sm text-zinc-200"
                      >
                        {t.languageLabel}
                      </label>
                      <select
                        id="settings-language"
                        value={draft.language}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            language: e.target.value as LanguageCode,
                          })
                        }
                        className="w-48 rounded-lg border border-white/10 bg-[#14161c] px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                      >
                        {LANGUAGES.map((lang) => (
                          <option
                            key={lang.code}
                            value={lang.code}
                            className="bg-[#14161c] text-zinc-100"
                          >
                            {lang.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                      <label
                        htmlFor="settings-ui-scale"
                        className="text-sm text-zinc-200"
                      >
                        {t.uiScaleLabel}
                      </label>
                      <select
                        id="settings-ui-scale"
                        value={String(normalizeUiScale(draft.uiScale))}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            uiScale: Number(e.target.value),
                          })
                        }
                        className="w-48 rounded-lg border border-white/10 bg-[#14161c] px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                      >
                        {UI_SCALE_OPTIONS.map((scale) => (
                          <option
                            key={scale}
                            value={String(scale)}
                            className="bg-[#14161c] text-zinc-100"
                          >
                            {Math.round(scale * 100)}%
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </section>

                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsStartup}
                  </div>
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="text-sm text-zinc-200">
                      {t.restoreSessionOnLaunch}
                    </div>
                    <Switch
                      checked={draft.restoreSessionOnLaunch !== false}
                      onChange={(v) =>
                        setDraft({ ...draft, restoreSessionOnLaunch: v })
                      }
                      label={t.restoreSessionOnLaunch}
                    />
                  </div>
                </section>

                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsCivitai}
                  </div>
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-sm text-zinc-200">
                        {t.civitaiEnabledLabel}
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-500">
                        {t.civitaiEnabledHint}
                      </div>
                    </div>
                    <Switch
                      checked={draft.civitaiEnabled !== false}
                      onChange={(v) =>
                        setDraft({ ...draft, civitaiEnabled: v })
                      }
                      label={t.civitaiEnabledLabel}
                    />
                  </div>
                </section>

                <section className="space-y-4 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    {t.settingsOutput}
                  </h3>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      {t.outputDirLabel}
                    </label>
                    <input
                      value={draft.outputDir}
                      onChange={(e) =>
                        setDraft({ ...draft, outputDir: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-400">
                      {t.filenameTemplateLabel}
                    </label>
                    <input
                      value={draft.filenameTemplate}
                      onChange={(e) =>
                        setDraft({ ...draft, filenameTemplate: e.target.value })
                      }
                      placeholder="{date}/{seq:5d}_{seed}"
                      className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {TEMPLATE_TOKENS.map((tok) => (
                        <button
                          key={tok}
                          type="button"
                          onClick={() => appendToken(tok)}
                          className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:border-indigo-400/40 hover:text-indigo-200"
                        >
                          {tok}
                        </button>
                      ))}
                    </div>
                    <div className="rounded-md border border-white/6 bg-[#14161c] px-3 py-1.5 text-xs text-zinc-400">
                      {t.filenamePreview}:{" "}
                      <span className="font-mono text-indigo-300">
                        {previewFilenameTemplate(draft.filenameTemplate)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 border-t border-white/6 pt-3.5">
                    <div className="min-w-0">
                      <div className="text-sm text-zinc-200">
                        {t.saveIntermediateImages}
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-500">
                        {t.saveIntermediateImagesHint}
                      </div>
                    </div>
                    <Switch
                      checked={Boolean(draft.saveIntermediateImages)}
                      onChange={(v) =>
                        setDraft({ ...draft, saveIntermediateImages: v })
                      }
                      label={t.saveIntermediateImages}
                    />
                  </div>
                </section>
              </div>
            )}

            {/* TAB 2: Paths */}
            {tab === "paths" && (
              <div className="space-y-5">
                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsPreprocessors}
                  </div>
                  <div className="divide-y divide-white/6">
                    {[
                      {
                        name: t.prepRmbg,
                        file: "rmbg.onnx",
                        model: "RMBG-1.4",
                        installed: Boolean(preprocessorsReady?.rmbg),
                        url: "https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model.onnx",
                      },
                      {
                        name: t.prepDepthName,
                        file: "depth_anything_small.onnx",
                        model: "Depth Anything Small",
                        installed: Boolean(preprocessorsReady?.depth),
                        url: "https://huggingface.co/yuvraj108c/Depth-Anything-Onnx/resolve/main/depth_anything_vits14.onnx",
                      },
                    ].map((item) => (
                      <div
                        key={item.file}
                        className="flex items-center gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-zinc-200">
                            {item.name}
                          </div>
                          <div className="mt-0.5 truncate text-xs text-zinc-500">
                            {item.model} ·{" "}
                            <span className="font-mono">{item.file}</span>
                          </div>
                        </div>
                        {item.installed ? (
                          <span className="shrink-0 text-xs text-emerald-300">
                            {t.prepInstalled}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void api.openExternalUrl(item.url)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                          >
                            <Download className="h-3 w-3" />
                            {t.prepDownload}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 border-t border-white/6 bg-[#0c0d11] px-4 py-2.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-400">
                      {preprocessorsReady?.dir ||
                        `${draft.engineDir}\\preprocessors`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void api.openPreprocessorsFolder()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/10"
                    >
                      <FolderOpen className="h-3 w-3" />
                      {t.prepOpenFolder}
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsDetailerModels}
                  </div>
                  <div className="divide-y divide-white/6">
                    {(detailerModels?.models ?? []).map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-zinc-200">{m.name}</div>
                          <div className="mt-0.5 truncate text-xs text-zinc-500">
                            {m.kind === "face" ? t.faceFix : t.handFix} ·{" "}
                            <span className="font-mono">{m.file}</span>
                            {m.requires && (
                              <>
                                {" + "}
                                <span className="font-mono">{m.requires}</span>
                              </>
                            )}
                          </div>
                        </div>
                        {m.installed ? (
                          <span className="shrink-0 text-xs text-emerald-300">
                            {t.prepInstalled}
                          </span>
                        ) : m.url ? (
                          <button
                            type="button"
                            onClick={() => void api.openExternalUrl(m.url)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                          >
                            <Download className="h-3 w-3" />
                            {t.prepDownload}
                          </button>
                        ) : (
                          <span className="shrink-0 text-right text-2xs text-zinc-500">
                            {t.detailerManualDownload}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 border-t border-white/6 bg-[#0c0d11] px-4 py-2.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-400">
                      {detailerModels?.dir || `${draft.engineDir}\\detectors`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void api.openDetectorsFolder()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/10"
                    >
                      <FolderOpen className="h-3 w-3" />
                      {t.prepOpenFolder}
                    </button>
                  </div>
                </section>

                <section className="space-y-3 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <label className="block text-sm font-semibold text-zinc-100">
                    {t.modelDirsLabel}
                  </label>
                  <div className="space-y-2">
                    {draft.modelDirs.map((dir, i) => (
                      <div
                        key={dir + i}
                        className="flex items-center gap-2 rounded-lg border border-white/8 bg-[#14161c] px-3 py-2 text-xs text-zinc-200"
                      >
                        <span className="flex-1 truncate font-mono">{dir}</span>
                        <button
                          type="button"
                          onClick={() => removeDir(i)}
                          className="rounded p-1 text-zinc-500 transition hover:bg-red-500/10 hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                    <div className="flex gap-2">
                      <input
                        value={newDir}
                        onChange={(e) => setNewDir(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && addDir()}
                        placeholder="E:\Path\To\models"
                        className="flex-1 rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                      />
                      <button
                        type="button"
                        onClick={addDir}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
                      >
                        <Plus className="h-3.5 w-3.5" /> {t.add}
                      </button>
                    </div>
                  </div>
                </section>

                <section className="space-y-4 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      {t.upscalerDirLabel}
                    </label>
                    <input
                      value={draft.upscalerDir}
                      onChange={(e) =>
                        setDraft({ ...draft, upscalerDir: e.target.value })
                      }
                      placeholder="E:\Projects\ComfyUI\models\upscale_models"
                      className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      {t.embdDirLabel}
                    </label>
                    <input
                      value={draft.embdDir ?? ""}
                      onChange={(e) =>
                        setDraft({ ...draft, embdDir: e.target.value })
                      }
                      placeholder="E:\Projects\ComfyUI\models\embeddings"
                      className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      {t.engineDirLabel}
                    </label>
                    <input
                      value={draft.engineDir}
                      onChange={(e) =>
                        setDraft({ ...draft, engineDir: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                    />
                  </div>
                </section>
              </div>
            )}

            {/* TAB 3: Engine */}
            {tab === "engine" && (
              <div className="space-y-5">
                <section className="rounded-xl border border-white/8 bg-[#0e1015]">
                  <div className="border-b border-white/6 px-4 py-3 text-sm font-semibold text-zinc-100">
                    {t.settingsPerformance}
                  </div>
                  <div className="divide-y divide-white/6">
                    {engineToggles.map((item) => {
                      const { title, flag } = splitFlagLabel(item.label);
                      return (
                        <div
                          key={item.key}
                          onClick={() => item.onChange(!item.checked)}
                          className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition hover:bg-white/[0.02]"
                        >
                          <div className="min-w-0">
                            <div className="text-sm text-zinc-200">{title}</div>
                            {flag && (
                              <span className="mt-0.5 inline-block font-mono text-xs text-zinc-500">
                                {flag}
                              </span>
                            )}
                          </div>
                          <div onClick={(e) => e.stopPropagation()}>
                            <Switch
                              checked={item.checked}
                              onChange={item.onChange}
                              label={title}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-4 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    {t.settingsAdvancedEngine}
                  </h3>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                        {t.enginePort}
                      </label>
                      <PortInput
                        value={draft.port}
                        onCommit={(port) => setDraft({ ...draft, port })}
                        className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                        {t.extraCliFlags}
                      </label>
                      <input
                        value={extraText}
                        onChange={(e) => setExtraText(e.target.value)}
                        placeholder="e.g. --weight-residency-ttl 600"
                        className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60"
                      />
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* TAB 4: MCP */}
            {tab === "mcp" && (
              <div className="space-y-5">
                <section className="space-y-4 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-100">
                        {t.mcpServer}
                      </h3>
                      <p className="mt-0.5 text-xs text-zinc-500">
                        {t.mcpToggleHint}
                      </p>
                    </div>
                    <Switch
                      checked={draft.mcpEnabled}
                      onChange={(v) => toggleMcpEnabled(v)}
                      label={t.enableMcp}
                    />
                  </div>

                  <div
                    className={`grid grid-cols-3 items-end gap-3 transition ${
                      draft.mcpEnabled ? "opacity-100" : "opacity-45"
                    }`}
                  >
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                        {t.mcpPort}
                      </label>
                      <PortInput
                        disabled={!draft.mcpEnabled}
                        value={draft.mcpPort}
                        onCommit={(mcpPort) => setDraft({ ...draft, mcpPort })}
                        className="w-full rounded-lg border border-white/10 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-400/60 disabled:cursor-not-allowed"
                      />
                    </div>
                    <div className="col-span-2 rounded-lg border border-white/6 bg-[#14161c] px-3 py-2 font-mono text-xs text-zinc-400">
                      http://127.0.0.1:{draft.mcpPort}/mcp
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* TAB 5: About */}
            {tab === "about" && (
              <div className="space-y-5">
                <section className="flex items-center gap-4 rounded-xl border border-white/8 bg-[#0e1015] p-5">
                  <img
                    src="/sngtoo-icon.svg"
                    alt="Sngtoo"
                    className="h-12 w-12 shrink-0 rounded-xl shadow-md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2.5">
                      <h3 className="text-base font-semibold text-white">
                        Sngtoo
                      </h3>
                      <span className="font-mono text-xs text-zinc-400">
                        {cleanVersion(appVersion || "0.2.0")}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {t.aboutTagline}
                    </p>
                  </div>
                </section>

                <section className="space-y-3 rounded-xl border border-white/8 bg-[#0e1015] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-100">
                        {t.appUpdatesTitle}
                      </h3>
                    </div>
                    <div className="flex items-center gap-2">
                      {updateStatus === "available" && updateInfo && (
                        <button
                          type="button"
                          onClick={onInstallUpdate}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-400"
                        >
                          <Download className="h-3.5 w-3.5" />
                          {t.installAndRestart}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          updateStatus === "checking" ||
                          updateStatus === "downloading" ||
                          updateStatus === "installing"
                        }
                        onClick={onCheckUpdate}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        {updateStatus === "checking" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {updateStatus === "checking"
                          ? t.checkingUpdates
                          : t.checkForUpdates}
                      </button>
                    </div>
                  </div>

                  {updateStatus === "up_to_date" && (
                    <div className="text-xs text-emerald-300">{t.upToDate}</div>
                  )}
                  {updateStatus === "available" && updateInfo && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                      <div className="font-medium">
                        {t.updateAvailable}: {cleanVersion(updateInfo.version)}
                      </div>
                      {updateInfo.body && (
                        <div className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-zinc-300">
                          {updateInfo.body}
                        </div>
                      )}
                    </div>
                  )}
                  {(updateStatus === "downloading" ||
                    updateStatus === "installing") && (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs text-indigo-300">
                        <span>
                          {updateStatus === "installing"
                            ? t.installingUpdate
                            : t.downloadingUpdate}
                        </span>
                        {updateProgress !== null && (
                          <span className="font-mono">{updateProgress}%</span>
                        )}
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-indigo-400 transition-all"
                          style={{
                            width: `${
                              updateStatus === "installing"
                                ? 100
                                : updateProgress ?? 20
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                  {updateStatus === "error" && updateError && (
                    <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                      {t.updateCheckFailed}: {updateError}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/8 bg-[#101218]/90 px-5 py-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg px-3.5 py-1.5 text-xs text-zinc-400 transition hover:bg-white/5 hover:text-white disabled:opacity-50"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onSaveClick}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {t.saveOnly}
          </button>
        </div>

        {/* Restart Engine Confirmation Overlay */}
        {confirmRestart && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/65 backdrop-blur-xs">
            <div className="w-[420px] max-w-[90%] rounded-xl border border-white/12 bg-[#161922] p-5 shadow-2xl">
              <h3 className="text-base font-semibold text-white">
                {t.restartPromptTitle}
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                {t.restartPromptDesc}
              </p>
              <div className="mt-5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmRestart(false)}
                  className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 transition hover:bg-white/5 hover:text-white disabled:opacity-50"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => commitSave(false)}
                  className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
                >
                  {t.restartLater}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => commitSave(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
                >
                  <RotateCw
                    className={`h-3.5 w-3.5 ${restarting ? "animate-spin" : ""}`}
                  />
                  {restarting ? t.restarting : t.restartNow}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
