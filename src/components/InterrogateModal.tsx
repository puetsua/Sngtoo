import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, ExternalLink, Info, Loader2, ScanSearch, Search, Settings, Upload } from "lucide-react";
import { api } from "../api";
import type { TranslationDict } from "../i18n";
import type { GenerationMeta, Wd14Tag } from "../types";
import { readImageFile, useClipboardImagePaste } from "../utils/canvasUtils";
import { Switch } from "./Switch";
import { ModalShell, SliderField } from "./ui";

export interface InterrogateSource {
  id: string;
  label: string;
  src: string;
  imageDataUrl?: string | null;
  filePath?: string | null;
  knownMeta?: GenerationMeta | null;
  knownNoMeta?: boolean;
}

export type InterrogateApplyMode = "newLayer" | "append" | "replace";

export function InterrogateModal({
  t,
  wd14Ready,
  initialSource,
  workspaceSources,
  onOpenSettingsPaths,
  onOpenWithMeta,
  onApplyPrompt,
  onFeedback,
  onClose,
}: {
  t: TranslationDict;
  wd14Ready: boolean;
  initialSource?: InterrogateSource | null;
  workspaceSources: InterrogateSource[];
  onOpenSettingsPaths: () => void;
  onOpenWithMeta: (meta: GenerationMeta, fileName?: string) => void;
  onApplyPrompt: (mode: InterrogateApplyMode, text: string) => void;
  onFeedback: (text: string, warn?: boolean) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<InterrogateSource | null>(initialSource ?? null);
  const [dragOver, setDragOver] = useState(false);
  const [checkingMeta, setCheckingMeta] = useState(false);
  const [embeddedMeta, setEmbeddedMeta] = useState<GenerationMeta | null>(null);
  const [forceInterrogate, setForceInterrogate] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tags, setTags] = useState<Wd14Tag[]>([]);
  const [threshold, setThreshold] = useState(0.35);
  const [includeCharacters, setIncludeCharacters] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [excludedNames, setExcludedNames] = useState<Set<string>>(() => new Set());
  const [copied, setCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  const loadFile = useCallback((file: File) => {
    readImageFile(file, (dataUrl) => {
      setSource({
        id: `upload-${Date.now()}`,
        label: file.name || "clipboard.png",
        src: dataUrl,
        imageDataUrl: dataUrl,
        filePath: null,
      });
      setForceInterrogate(false);
    });
  }, []);

  useClipboardImagePaste(true, loadFile, true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runInterrogate = useCallback(async (target: InterrogateSource, seq: number) => {
    if (!wd14Ready) {
      setAnalyzing(false);
      return;
    }
    setAnalyzing(true);
    setError(null);
    try {
      const res = await api.interrogateImage({
        image: target.filePath ? null : (target.imageDataUrl ?? target.src),
        filePath: target.filePath ?? null,
      });
      if (reqSeqRef.current !== seq) return;
      setTags(res.tags);
      setExcludedNames(new Set());
    } catch (e) {
      if (reqSeqRef.current !== seq) return;
      setTags([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (reqSeqRef.current === seq) setAnalyzing(false);
    }
  }, [wd14Ready]);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    setError(null);
    setTags([]);
    setExcludedNames(new Set());
    setCopied(false);

    if (!source) {
      setCheckingMeta(false);
      setEmbeddedMeta(null);
      setAnalyzing(false);
      return;
    }

    if (forceInterrogate) {
      setCheckingMeta(false);
      void runInterrogate(source, seq);
      return;
    }

    if (source.knownMeta?.prompt?.trim()) {
      setCheckingMeta(false);
      setEmbeddedMeta(source.knownMeta);
      setAnalyzing(false);
      return;
    }

    if (source.knownNoMeta) {
      setCheckingMeta(false);
      setEmbeddedMeta(null);
      void runInterrogate(source, seq);
      return;
    }

    setCheckingMeta(true);
    setEmbeddedMeta(null);
    void api.inspectImageMeta({
      image: source.filePath ? null : (source.imageDataUrl ?? source.src),
      filePath: source.filePath ?? null,
    })
      .then((meta) => {
        if (reqSeqRef.current !== seq) return;
        setCheckingMeta(false);
        if (meta?.prompt?.trim()) {
          setEmbeddedMeta(meta);
          setAnalyzing(false);
        } else {
          setEmbeddedMeta(null);
          void runInterrogate(source, seq);
        }
      })
      .catch(() => {
        if (reqSeqRef.current !== seq) return;
        setCheckingMeta(false);
        setEmbeddedMeta(null);
        void runInterrogate(source, seq);
      });
  }, [source, forceInterrogate, runInterrogate]);

  const activeTags = useMemo(() => {
    const chars: Wd14Tag[] = [];
    const general: Wd14Tag[] = [];
    for (const tag of tags) {
      if (tag.category === "rating") continue;
      if (tag.confidence < threshold) continue;
      if (tag.category === "character") {
        if (includeCharacters) chars.push(tag);
      } else {
        general.push(tag);
      }
    }
    return { chars, general, all: [...chars, ...general] };
  }, [tags, threshold, includeCharacters]);

  const filteredTags = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return activeTags;
    const match = (tag: Wd14Tag) => tag.prompt.toLowerCase().includes(q) || tag.name.toLowerCase().includes(q);
    const chars = activeTags.chars.filter(match);
    const general = activeTags.general.filter(match);
    return { chars, general, all: [...chars, ...general] };
  }, [activeTags, filterText]);

  const selectedPrompt = useMemo(
    () => activeTags.all.filter((tag) => !excludedNames.has(tag.name)).map((tag) => tag.prompt).join(", "),
    [activeTags.all, excludedNames],
  );

  const filteredSelectedCount = useMemo(
    () => filteredTags.all.filter((tag) => !excludedNames.has(tag.name)).length,
    [filteredTags.all, excludedNames],
  );

  const toggleTag = (name: string) => {
    setExcludedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAllVisible = () => {
    setExcludedNames((prev) => {
      const next = new Set(prev);
      for (const tag of filteredTags.all) next.delete(tag.name);
      return next;
    });
  };

  const clearVisible = () => {
    setExcludedNames((prev) => {
      const next = new Set(prev);
      for (const tag of filteredTags.all) next.add(tag.name);
      return next;
    });
  };

  const copyText = async (text: string) => {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onFeedback(t.wd14PromptCopied);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (e) {
      onFeedback(String(e), true);
    }
  };

  const hasMetaBlock = Boolean(embeddedMeta?.prompt?.trim() && !forceInterrogate);
  const canOutput = Boolean(selectedPrompt.trim() && !analyzing && !checkingMeta && !hasMetaBlock);

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        setDragOver(true);
      }
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget === e.target) setDragOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      const file = Array.from(e.dataTransfer?.files ?? []).find((f) => f.type.startsWith("image/"));
      if (!file) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      loadFile(file);
    },
  };

  const renderChip = (tag: Wd14Tag) => {
    const selected = !excludedNames.has(tag.name);
    const isChar = tag.category === "character";
    return (
      <button
        key={tag.name}
        type="button"
        aria-pressed={selected}
        onClick={() => toggleTag(tag.name)}
        className={`ds-focus-ring inline-flex min-h-control-sm items-center gap-1.5 rounded-chip border px-2 py-0.5 text-xs transition ${
          selected
            ? isChar
              ? "border-line-info bg-info-soft text-fg-info"
              : "border-line-accent bg-accent-soft text-fg-strong"
            : "border-line-control bg-surface text-fg-muted hover:bg-state-hover hover:text-fg"
        }`}
      >
        <span>{tag.prompt}</span>
        <span className="font-mono text-2xs text-fg-subtle">{Math.round(tag.confidence * 100)}%</span>
      </button>
    );
  };

  return (
    <ModalShell
      title={t.wd14Title}
      icon={<ScanSearch aria-hidden="true" className="h-icon-md w-icon-md text-fg-accent" />}
      closeLabel={t.close}
      onClose={onClose}
      widthClass="w-[760px]"
      maxHeightClass="h-[580px] max-h-[86vh] overflow-hidden"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button
            type="button"
            disabled={!canOutput}
            onClick={() => void copyText(selectedPrompt)}
            className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control border border-line-control bg-state-hover px-3 py-1.5 text-xs font-medium text-fg transition hover:bg-state-active disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copied ? <Check aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-success" /> : <Copy aria-hidden="true" className="h-icon-sm w-icon-sm" />}
            {copied ? t.copied : t.wd14CopyPrompt}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canOutput}
              onClick={() => { onApplyPrompt("replace", selectedPrompt); onClose(); }}
              className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg-strong disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t.wd14Replace}
            </button>
            <button
              type="button"
              disabled={!canOutput}
              onClick={() => { onApplyPrompt("append", selectedPrompt); onClose(); }}
              className="ds-focus-ring rounded-control border border-line-control bg-state-hover px-3 py-1.5 text-xs font-medium text-fg transition hover:bg-state-active disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t.wd14Append}
            </button>
            <button
              type="button"
              disabled={!canOutput}
              onClick={() => { onApplyPrompt("newLayer", selectedPrompt); onClose(); }}
              className="ds-focus-ring rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover active:bg-accent-solid-active disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t.wd14AddLayer}
            </button>
          </div>
        </div>
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        aria-label={t.wd14DropTitle}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) loadFile(f);
          e.target.value = "";
        }}
      />

      <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr]" {...dropHandlers}>
        {/* Left column: external image drop/preview + threshold controls */}
        <div className={`flex min-h-0 flex-col gap-3 overflow-y-auto border-r border-line-subtle bg-sunken p-3.5 ${dragOver ? "ring-2 ring-inset ring-focus-ring" : ""}`}>
          {source ? (
            <div className="space-y-2">
              <div className="relative overflow-hidden rounded-card border border-line-subtle bg-canvas">
                <img src={source.src} alt={source.label} className="h-44 w-full object-contain" />
                <div className="flex items-center justify-between gap-2 border-t border-line-subtle bg-surface px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-xs text-fg-muted" title={source.label}>{source.label}</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="ds-focus-ring inline-flex min-h-control-sm shrink-0 items-center rounded-chip px-2 text-xs font-medium text-fg-accent hover:bg-state-hover"
                  >
                    {t.wd14ReplaceImage}
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="ds-focus-ring flex w-full items-center justify-between gap-2 rounded-control border border-dashed border-line-strong bg-surface px-2.5 py-1.5 text-xs text-fg-muted transition hover:border-line-accent hover:text-fg"
              >
                <span className="truncate">{t.wd14DropReplace}</span>
                <span className="shrink-0 rounded-chip border border-line-subtle bg-canvas px-1.5 py-0.5 font-mono text-2xs text-fg">Ctrl+V</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`ds-focus-ring flex flex-col items-center justify-center gap-2 rounded-card border border-dashed px-4 py-8 text-center transition ${
                dragOver ? "border-line-accent bg-accent-subtle" : "border-line-strong bg-surface hover:border-line-accent hover:bg-accent-subtle"
              }`}
            >
              <Upload aria-hidden="true" className="h-icon-lg w-icon-lg text-fg-accent" />
              <span className="text-xs font-medium text-fg-strong">{t.wd14DropTitle}</span>
              <span className="text-2xs leading-relaxed text-fg-subtle">{t.wd14DropHint}</span>
            </button>
          )}

          {workspaceSources.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-2xs font-medium text-fg-subtle">{t.wd14QuickSources}</div>
              <div className="grid grid-cols-3 gap-1.5">
                {workspaceSources.map((ws) => {
                  const active = source?.id === ws.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      title={ws.label}
                      aria-pressed={active}
                      onClick={() => { setSource(ws); setForceInterrogate(false); }}
                      className={`ds-focus-ring group relative overflow-hidden rounded-control border bg-canvas transition ${
                        active ? "border-line-accent ring-1 ring-focus-ring" : "border-line-subtle hover:border-line-strong"
                      }`}
                    >
                      <img src={ws.src} alt={ws.label} className="h-12 w-full object-cover" />
                      <span className="block truncate bg-surface px-1 py-0.5 text-center text-2xs text-fg-muted">{ws.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-auto space-y-3 border-t border-line-subtle pt-3">
            <SliderField
              label={t.wd14Threshold}
              valueText={threshold.toFixed(2)}
              value={threshold}
              min={0.15}
              max={0.85}
              editMin={0.1}
              editMax={0.95}
              step={0.05}
              onChange={setThreshold}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-fg-muted">{t.wd14IncludeCharacters}</span>
              <Switch
                size="sm"
                checked={includeCharacters}
                onChange={setIncludeCharacters}
                label={t.wd14IncludeCharacters}
              />
            </div>
          </div>
        </div>

        {/* Right column: status / metadata guard / output preview + selectable tags */}
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
          {!source ? (
            !wd14Ready ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <AlertTriangle aria-hidden="true" className="h-icon-lg w-icon-lg text-fg-warning" />
                <div className="text-sm font-semibold text-fg-strong">{t.wd14ModelMissingTitle}</div>
                <p className="max-w-xs text-xs leading-relaxed text-fg-muted">{t.wd14ModelMissingDesc}</p>
                <button
                  type="button"
                  onClick={() => { onClose(); onOpenSettingsPaths(); }}
                  className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover"
                >
                  <Settings aria-hidden="true" className="h-icon-sm w-icon-sm" />
                  {t.wd14OpenSettings}
                </button>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-fg-subtle">
                <ScanSearch aria-hidden="true" className="h-icon-lg w-icon-lg text-fg-disabled" />
                <div className="text-sm font-medium text-fg-muted">{t.wd14DropTitle}</div>
                <div className="max-w-xs text-xs text-fg-subtle">{t.wd14DropHint}</div>
              </div>
            )
          ) : checkingMeta ? (
            <div role="status" className="flex flex-1 items-center justify-center gap-2 text-xs text-fg-muted">
              <Loader2 aria-hidden="true" className="h-icon-md w-icon-md animate-spin text-fg-accent" />
              <span>{t.wd14Analyzing}</span>
            </div>
          ) : hasMetaBlock && embeddedMeta ? (
            <div className="space-y-3">
              <div role="status" className="rounded-card border border-line-info bg-info-soft p-3.5">
                <div className="flex items-start gap-2.5">
                  <Info aria-hidden="true" className="mt-0.5 h-icon-md w-icon-md shrink-0 text-fg-info" />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div className="text-xs font-semibold text-fg-strong">{t.wd14HasMetaTitle}</div>
                    <pre className="max-h-36 select-text overflow-y-auto rounded-control border border-line-subtle bg-inset p-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-fg">
                      {embeddedMeta.prompt}
                    </pre>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText(embeddedMeta.prompt)}
                        className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control border border-line-control bg-surface px-2.5 py-1.5 text-xs font-medium text-fg transition hover:bg-state-hover"
                      >
                        <Copy aria-hidden="true" className="h-icon-sm w-icon-sm" />
                        {t.wd14CopyOriginalPrompt}
                      </button>
                      <button
                        type="button"
                        onClick={() => { onOpenWithMeta(embeddedMeta, source.label); onClose(); }}
                        className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover"
                      >
                        <ExternalLink aria-hidden="true" className="h-icon-sm w-icon-sm" />
                        {t.openInNewFile}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setForceInterrogate(true)}
                  className="ds-focus-ring rounded-control px-2 py-1 text-xs text-fg-muted underline underline-offset-4 transition hover:text-fg-strong"
                >
                  {t.wd14RunAnyway}
                </button>
              </div>
            </div>
          ) : !wd14Ready ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
              <AlertTriangle aria-hidden="true" className="h-icon-lg w-icon-lg text-fg-warning" />
              <div className="text-sm font-semibold text-fg-strong">{t.wd14ModelMissingTitle}</div>
              <p className="max-w-xs text-xs leading-relaxed text-fg-muted">{t.wd14ModelMissingDesc}</p>
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettingsPaths(); }}
                className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent transition hover:bg-accent-solid-hover"
              >
                <Settings aria-hidden="true" className="h-icon-sm w-icon-sm" />
                {t.wd14OpenSettings}
              </button>
            </div>
          ) : analyzing ? (
            <div role="status" className="flex flex-1 flex-col items-center justify-center gap-2.5 text-xs text-fg-muted">
              <Loader2 aria-hidden="true" className="h-icon-lg w-icon-lg animate-spin text-fg-accent" />
              <span>{t.wd14Analyzing}</span>
            </div>
          ) : error ? (
            <div role="alert" className="rounded-card border border-line-danger bg-danger-soft p-3.5 text-xs leading-relaxed text-fg-danger">
              {error}
            </div>
          ) : (
            <>
              <div className="max-h-24 shrink-0 overflow-y-auto rounded-card border border-line-control bg-inset p-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-fg-accent select-text">
                {selectedPrompt || <span className="text-fg-subtle">—</span>}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="relative flex-1">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1.5 left-2.5 h-icon-sm w-icon-sm text-fg-subtle" />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder={t.wd14FilterPlaceholder}
                    aria-label={t.wd14FilterPlaceholder}
                    className="ds-focus-ring w-full rounded-control border border-line-control bg-sunken py-1 pr-2.5 pl-8 text-xs text-fg-strong placeholder:text-fg-subtle"
                  />
                </div>
                <button
                  type="button"
                  disabled={filteredTags.all.length === 0}
                  onClick={selectAllVisible}
                  className="ds-focus-ring rounded-control px-2 py-1 text-xs font-medium text-fg-accent transition hover:bg-state-hover disabled:opacity-40"
                >
                  {t.wd14SelectAll}
                </button>
                <button
                  type="button"
                  disabled={filteredSelectedCount === 0}
                  onClick={clearVisible}
                  className="ds-focus-ring rounded-control px-2 py-1 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg disabled:opacity-40"
                >
                  {t.clear}
                </button>
              </div>

              {filteredTags.all.length === 0 ? (
                <div className="flex flex-1 items-center justify-center text-xs text-fg-subtle">{t.wd14NoTags}</div>
              ) : (
                <div className="space-y-3">
                  {filteredTags.chars.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-2xs font-medium text-fg-info">
                        <span className="h-1.5 w-1.5 rounded-pill bg-info" />
                        <span>{t.wd14CategoryCharacter}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {filteredTags.chars.map(renderChip)}
                      </div>
                    </div>
                  )}
                  {filteredTags.general.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-2xs font-medium text-fg-muted">
                        <span className="h-1.5 w-1.5 rounded-pill bg-accent" />
                        <span>{t.wd14CategoryGeneral}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {filteredTags.general.map(renderChip)}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
