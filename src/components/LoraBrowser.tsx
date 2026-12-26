import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, Check, Copy, ExternalLink, Grid2x2, ImagePlus, List, Loader2,
  PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, RefreshCw, RotateCcw, Search, Star, X,
} from "lucide-react";
import { api } from "../api";
import type { TranslationDict } from "../i18n";
import { loraCompatStatus, type CivitaiInfo, type LoraIndexEntry, type LoraSelection } from "../types";
import { civitaiImageUrl, clearCivitaiCache, fetchCivitaiInfo, getCachedCivitai } from "../utils/civitai";

const ICON_BTN = "ds-focus-ring grid h-control-md w-control-md shrink-0 place-items-center rounded-control text-fg-muted transition hover:bg-state-hover hover:text-fg-strong disabled:opacity-50";
const HUE_PAIRS: [number, number][] = [[265, 330], [330, 45], [215, 215], [200, 290], [220, 220], [32, 48], [240, 320], [198, 45], [5, 42], [340, 48], [28, 35], [160, 155]];
const BASE_TAG: Record<string, string> = { anima: "text-fg-success", anima29: "text-fg-accent", illustrious: "text-fg-accent", sdxl: "text-fg-info", sd1: "text-fg-warning" };
const BASE_NAME: Record<string, string> = { anima: "Anima 1.0", anima29: "Anima 2.9B", illustrious: "IllustriousXL", sdxl: "SDXL", sd1: "SD 1.5" };

function gradientFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  const [h1, h2] = HUE_PAIRS[Math.abs(h) % HUE_PAIRS.length];
  return `linear-gradient(140deg, hsl(${h1} 58% 22%), hsl(${h1} 62% 40%) 50%, hsl(${h2} 72% 66%))`;
}

const formatBytes = (b: number) => (!b || b <= 0 ? "—" : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(b >= 100 * 1024 ** 2 ? 0 : 1)} MB`);
const baseLabel = (base: string, t: TranslationDict) => BASE_NAME[base] ?? t.loraBaseUnknown;
const loraLayoutKey = (e: LoraIndexEntry) => (e.baseModel === "anima" ? (e.animaLayout === "anima29" ? "anima29" : "anima") : e.baseModel);
const loraCacheKey = (e: LoraIndexEntry) => `${e.path}|${e.modifiedTs}:${e.sizeBytes}`;

const thumbCache = new Map<string, string | null>();
const thumbPending = new Map<string, Promise<string | null>>();

function useLoraThumb(path: string, enabled: boolean, key: string) {
  const [thumb, setThumb] = useState<string | null | undefined>(() => (thumbCache.has(key) ? thumbCache.get(key) : undefined));
  useEffect(() => {
    if (!enabled) return setThumb(null);
    if (thumbCache.has(key)) return setThumb(thumbCache.get(key) ?? null);
    setThumb(undefined);
    let alive = true;
    let pending = thumbPending.get(key);
    if (!pending) {
      pending = api.getLoraThumbnail(path)
        .then((res) => { if (res) thumbCache.set(key, res); thumbPending.delete(key); return res ?? null; })
        .catch(() => { thumbPending.delete(key); return null; });
      thumbPending.set(key, pending);
    }
    pending.then((res) => { if (alive) setThumb(res); });
    return () => { alive = false; };
  }, [path, enabled, key]);
  return thumb;
}

function useCivitaiInfo(path: string, enabled: boolean, key: string) {
  const [info, setInfo] = useState<CivitaiInfo | null | undefined>(() => (enabled ? getCachedCivitai(path, key) : undefined));
  useEffect(() => {
    if (!enabled || !path) return setInfo(undefined);
    const cached = getCachedCivitai(path, key);
    if (cached !== undefined) return setInfo(cached);
    setInfo(undefined);
    let alive = true;
    void fetchCivitaiInfo(path, key).then((res) => { if (alive) setInfo(res); });
    return () => { alive = false; };
  }, [path, enabled, key]);
  return enabled ? info ?? null : null;
}

function LoraThumb({
  entry, rounded = "rounded-card", large = false, selected = false, civitaiEnabled = false, cacheRev = 0, children,
}: {
  entry: LoraIndexEntry; rounded?: string; large?: boolean; selected?: boolean; civitaiEnabled?: boolean; cacheRev?: number; children?: ReactNode;
}) {
  const localThumb = useLoraThumb(entry.path, entry.hasThumbnail && !entry.missing, `${loraCacheKey(entry)}|${entry.thumbnailSource ?? ""}|${cacheRev}`);
  const [inView, setInView] = useState(large);
  const holderRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!civitaiEnabled || large || localThumb || !holderRef.current) return;
    if (typeof IntersectionObserver === "undefined") return setInView(true);
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setInView(true); io.disconnect(); } }, { rootMargin: "120px" });
    io.observe(holderRef.current);
    return () => io.disconnect();
  }, [civitaiEnabled, large, localThumb]);

  const civitai = useCivitaiInfo(entry.path, civitaiEnabled && !entry.missing && localThumb === null && (large || inView), loraCacheKey(entry));
  const thumb = localThumb || (civitaiEnabled && civitai?.images?.length ? civitaiImageUrl(civitai.images[0], large ? 900 : 450) : null);

  return (
    <div
      ref={holderRef}
      className={`relative w-full overflow-hidden ${rounded} ${large ? "aspect-[4/3]" : "aspect-[3/4]"}`}
      style={entry.missing
        ? { background: "repeating-linear-gradient(135deg, var(--color-surface) 0 8px, var(--color-sunken) 8px 16px)" }
        : { background: gradientFor(entry.name) }}
    >
      {thumb ? (
        <img src={thumb} alt={entry.name} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <div className="absolute inset-0 grid place-items-center text-fg-strong opacity-45">
          {entry.missing ? <AlertTriangle aria-hidden="true" className={`${large ? "h-9 w-9" : "h-6 w-6"} text-fg-danger`} />
            : <span className={large ? "text-4xl font-semibold" : "text-2xl font-semibold"}>{(entry.name || "?").trim().charAt(0).toUpperCase()}</span>}
        </div>
      )}
      {selected && <div className="pointer-events-none absolute inset-0 border-2 border-focus-ring bg-accent-soft" />}
      {children}
    </div>
  );
}

export function LoraBrowser({
  t, entries, loading, error, scannedAt, currentFamily, currentAnimaLayout, currentModelLabel, civitaiEnabled = false,
  selectedLoras, leftOpenDefault = true, rightOpenDefault = true, onPanelPrefsChange,
  onToggle, onCoverChange, onFavoriteChange, onRefresh, onClose,
}: {
  t: TranslationDict; entries: LoraIndexEntry[]; loading: boolean; error: string | null; scannedAt?: string;
  currentFamily?: string; currentAnimaLayout?: string; currentModelLabel?: string; civitaiEnabled?: boolean; selectedLoras: LoraSelection[];
  leftOpenDefault?: boolean; rightOpenDefault?: boolean; onPanelPrefsChange?: (leftOpen: boolean, rightOpen: boolean) => void;
  onToggle: (path: string) => void; onCoverChange: (path: string, coverPath: string | null) => Promise<void>;
  onFavoriteChange: (path: string, favorite: boolean) => void; onRefresh: () => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [favOnly, setFavOnly] = useState(false);
  const [recentOnly, setRecentOnly] = useState(false);
  const [baseFilter, setBaseFilter] = useState("all");
  const [folderFilter, setFolderFilter] = useState("all");
  const [matchOnly, setMatchOnly] = useState(true);
  const [sort, setSort] = useState<"recent" | "name" | "size" | "modified">("recent");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [stagedPaths, setStagedPaths] = useState<Set<string>>(() => new Set(selectedLoras.map((l) => l.path)));
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const [leftOpen, setLeftOpen] = useState(leftOpenDefault);
  const [rightOpen, setRightOpen] = useState(rightOpenDefault);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverRev, setCoverRev] = useState(0);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { setLeftOpen(leftOpenDefault); }, [leftOpenDefault]);
  useEffect(() => { setRightOpen(rightOpenDefault); }, [rightOpenDefault]);
  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => () => { if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const notify = useCallback((kind: "ok" | "error", text: string) => {
    setFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => { setFeedback(null); feedbackTimerRef.current = null; }, kind === "error" ? 5000 : 2500);
  }, []);

  const copyTrigger = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify("ok", t.loraTriggerCopied.replace("{text}", text));
    } catch (e) {
      notify("error", t.loraCopyFailed.replace("{error}", e instanceof Error ? e.message : String(e)));
    }
  }, [notify, t.loraCopyFailed, t.loraTriggerCopied]);

  const toggleStaged = useCallback((path: string) => {
    setStagedPaths((prev) => { const n = new Set(prev); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  }, []);

  const commitAndClose = useCallback(() => {
    const orig = new Set(selectedLoras.map((l) => l.path));
    for (const p of stagedPaths) if (!orig.has(p)) onToggle(p);
    for (const p of orig) if (!stagedPaths.has(p)) onToggle(p);
    onClose();
  }, [selectedLoras, stagedPaths, onToggle, onClose]);

  const selectedMap = useMemo(() => {
    const orig = new Map(selectedLoras.map((l) => [l.path, l]));
    return new Map([...stagedPaths].map((p) => [p, orig.get(p) ?? { path: p, multiplier: 1 }]));
  }, [selectedLoras, stagedPaths]);

  const entryByPath = useMemo(() => new Map(entries.map((e) => [e.path, e])), [entries]);
  const canMatchFamily = currentFamily === "anima" || currentFamily === "sdxl";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => (
      (!favOnly || e.favorite) &&
      (!recentOnly || Boolean(e.lastUsed)) &&
      (baseFilter === "all" || loraLayoutKey(e) === baseFilter) &&
      (folderFilter === "all" || (e.folder.split("/")[0] || "") === folderFilter) &&
      (!(matchOnly && canMatchFamily) || loraCompatStatus(e.baseModel, currentFamily, e.animaLayout, currentAnimaLayout) === "ok") &&
      (!q || `${e.name} ${e.folder} ${e.relativePath} ${e.triggers.join(" ")}`.toLowerCase().includes(q))
    )).sort((a, b) =>
      Number(a.missing) - Number(b.missing) ||
      (sort === "name" ? a.name.localeCompare(b.name)
        : sort === "size" ? b.sizeBytes - a.sizeBytes
        : sort === "modified" ? b.modifiedTs - a.modifiedTs
        : (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || a.name.localeCompare(b.name))
    );
  }, [entries, query, favOnly, recentOnly, baseFilter, folderFilter, matchOnly, canMatchFamily, currentFamily, currentAnimaLayout, sort]);

  const folders = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries) { const top = e.folder.split("/")[0] || ""; m.set(top, (m.get(top) ?? 0) + 1); }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [entries]);

  const baseCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries) if (!e.missing) { const k = loraLayoutKey(e); m.set(k, (m.get(k) ?? 0) + 1); }
    return m;
  }, [entries]);

  const activeEntry = (detailPath && entryByPath.get(detailPath)) || filtered[0] || entries[0] || null;
  const activeSel = activeEntry ? selectedMap.get(activeEntry.path) ?? null : null;
  const activeCivitai = useCivitaiInfo(activeEntry?.path ?? "", civitaiEnabled && !!activeEntry && !activeEntry.missing, activeEntry ? loraCacheKey(activeEntry) : "");
  const detailTriggers = activeEntry ? (activeEntry.triggers.length > 0 ? activeEntry.triggers : activeCivitai?.trainedWords ?? []) : [];
  const handleCardClick = (entry: LoraIndexEntry) => { setDetailPath(entry.path); if (!entry.missing) toggleStaged(entry.path); };
  const activeIncompatible = Boolean(activeEntry && !activeEntry.missing && loraCompatStatus(activeEntry.baseModel, currentFamily, activeEntry.animaLayout, currentAnimaLayout) === "bad");

  const chooseCover = async () => {
    if (!activeEntry || activeEntry.missing || coverBusy) return;
    const path = activeEntry.path;
    setCoverBusy(true);
    try {
      const picked = await api.pickLoraCoverPath(t.loraCoverDialogTitle);
      if (!picked) return;
      await onCoverChange(path, picked);
      thumbCache.clear(); thumbPending.clear();
      setCoverRev((v) => v + 1);
      notify("ok", t.loraCoverUpdated);
    } catch (e) {
      notify("error", t.loraCoverFailed.replace("{error}", e instanceof Error ? e.message : String(e)));
    } finally {
      setCoverBusy(false);
    }
  };

  const resetCover = async () => {
    if (!activeEntry || activeEntry.missing || coverBusy) return;
    const path = activeEntry.path;
    setCoverBusy(true);
    try {
      await onCoverChange(path, null);
      thumbCache.clear(); thumbPending.clear();
      setCoverRev((v) => v + 1);
      notify("ok", t.loraCoverCleared);
    } catch (e) {
      notify("error", t.loraCoverFailed.replace("{error}", e instanceof Error ? e.message : String(e)));
    } finally {
      setCoverBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 backdrop-blur-xs" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t.loraBrowser} className="flex h-[86vh] max-h-[840px] w-full max-w-[1220px] flex-col overflow-hidden rounded-overlay border border-line-subtle bg-raised shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center gap-2 border-b border-line-subtle px-4 py-2.5">
          <button type="button" onClick={() => { const next = !leftOpen; setLeftOpen(next); onPanelPrefsChange?.(next, rightOpen); }} title={t.loraShowLeft} aria-label={t.loraShowLeft} className={ICON_BTN}>
            {leftOpen ? <PanelLeftClose aria-hidden="true" className="h-icon-md w-icon-md" /> : <PanelLeftOpen aria-hidden="true" className="h-icon-md w-icon-md" />}
          </button>
          <div className="flex items-center gap-2 text-sm font-semibold text-fg-strong">
            <span aria-hidden="true" className="text-fg-accent">▤</span>
            {t.loraBrowser}
            <span className="text-xs font-normal text-fg-subtle">{entries.length}</span>
          </div>
          {scannedAt && <span className="hidden text-2xs text-fg-subtle sm:inline">{t.loraScanInfo} {new Date(scannedAt).toLocaleTimeString()}</span>}
          <div className="flex-1" />
          <div className="flex items-center gap-1">
            <button type="button" disabled={loading} title={t.loraRescan} aria-label={t.loraRescan} className={ICON_BTN}
              onClick={() => { thumbCache.clear(); thumbPending.clear(); clearCivitaiCache(); onRefresh(); }}
            >
              <RefreshCw aria-hidden="true" className={`h-icon-md w-icon-md ${loading ? "animate-spin" : ""}`} />
            </button>
            <div className="inline-flex h-control-md overflow-hidden rounded-control border border-line-control">
              {([["grid", t.loraGrid, Grid2x2], ["list", t.loraList, List]] as const).map(([mode, label, Icon]) => (
                <button key={mode} type="button" title={label} aria-label={label} onClick={() => setView(mode)}
                  className={`ds-focus-ring grid h-full w-control-md place-items-center transition ${view === mode ? "bg-accent-soft text-fg-strong" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
                >
                  <Icon aria-hidden="true" className="h-icon-md w-icon-md" />
                </button>
              ))}
            </div>
            <button type="button" onClick={() => { const next = !rightOpen; setRightOpen(next); onPanelPrefsChange?.(leftOpen, next); }} title={t.loraShowRight} aria-label={t.loraShowRight} className={ICON_BTN}>
              {rightOpen ? <PanelRightClose aria-hidden="true" className="h-icon-md w-icon-md" /> : <PanelRightOpen aria-hidden="true" className="h-icon-md w-icon-md" />}
            </button>
            <button type="button" onClick={onClose} aria-label={t.close} className={ICON_BTN}><X aria-hidden="true" className="h-icon-md w-icon-md" /></button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          {leftOpen && (
            <aside className="flex w-44 shrink-0 flex-col gap-3 overflow-y-auto border-r border-line-subtle bg-sunken p-3">
              <div>
                <div className="mb-1 text-2xs font-medium tracking-wider text-fg-subtle uppercase">{t.loraLibrary}</div>
                <FilterItem active={!favOnly && !recentOnly} label={t.all} count={entries.length} onClick={() => { setFavOnly(false); setRecentOnly(false); }} />
                <FilterItem active={favOnly} label={`★ ${t.loraFavorites}`} count={entries.filter((e) => e.favorite).length} onClick={() => { setFavOnly(true); setRecentOnly(false); }} />
                <FilterItem active={recentOnly} label={`◷ ${t.loraRecent}`} count={entries.filter((e) => e.lastUsed).length} onClick={() => { setFavOnly(false); setRecentOnly(true); }} />
              </div>
              <div>
                <div className="mb-1 text-2xs font-medium tracking-wider text-fg-subtle uppercase">{t.loraBaseModel}</div>
                <FilterItem active={baseFilter === "all"} label={t.all} onClick={() => setBaseFilter("all")} />
                {["anima", "anima29", "illustrious", "sdxl", "sd1", "unknown"].map((b) => (
                  <FilterItem key={b} active={baseFilter === b} label={baseLabel(b, t)} count={baseCounts.get(b) ?? 0} onClick={() => setBaseFilter(b)} />
                ))}
              </div>
              <div>
                <div className="mb-1 text-2xs font-medium tracking-wider text-fg-subtle uppercase">{t.loraFolder}</div>
                <FilterItem active={folderFilter === "all"} label={t.all} onClick={() => setFolderFilter("all")} />
                {folders.map(([folder, count]) => (
                  <FilterItem key={folder || "__root"} active={folderFilter === folder} label={folder ? `${folder}/` : t.loraFolderRoot} count={count} onClick={() => setFolderFilter(folder)} />
                ))}
              </div>
            </aside>
          )}

          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-col gap-2 border-b border-line-subtle px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[160px] flex-1">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 h-icon-sm w-icon-sm -translate-y-1/2 text-fg-subtle" />
                  <input ref={searchRef} aria-label={t.loraSearchPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.loraSearchPlaceholder}
                    className="ds-focus-ring w-full rounded-control border border-line-control bg-sunken py-1.5 pr-2 pl-8 text-xs text-fg-strong placeholder:text-fg-subtle"
                  />
                </div>
                {canMatchFamily && (
                  <button type="button" onClick={() => setMatchOnly((v) => !v)} title={currentModelLabel}
                    className={`ds-focus-ring rounded-control border px-2 py-1.5 text-xs font-medium ${matchOnly ? "border-line-accent bg-accent-soft text-fg-strong" : "border-line-control bg-state-hover text-fg-muted"}`}
                  >
                    {matchOnly ? "✓ " : ""}{t.loraMatchCurrent}
                  </button>
                )}
                <select aria-label={t.loraSortRecent} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}
                  className="ds-focus-ring rounded-control border border-line-control bg-sunken px-2 py-1.5 text-xs text-fg"
                >
                  <option value="recent">{t.loraSortRecent}</option>
                  <option value="name">{t.loraSortName}</option>
                  <option value="size">{t.loraSortSize}</option>
                  <option value="modified">{t.loraSortModified}</option>
                </select>
                <span className="text-2xs text-fg-subtle">{filtered.length} / {entries.length}</span>
              </div>
              {error && <div role="alert" className="rounded-control border border-line-danger bg-danger-soft px-2 py-1 text-xs text-fg-danger">{error}</div>}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {loading && !entries.length ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-fg-subtle"><Loader2 aria-hidden="true" className="h-icon-md w-icon-md animate-spin" />{t.loraLoading}</div>
              ) : !filtered.length ? (
                <div className="py-12 text-center text-xs text-fg-subtle">{t.loraEmpty}</div>
              ) : (
                <div className={view === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2" : "flex flex-col gap-1"}>
                  {filtered.map((entry) => (
                    <LoraItem
                      key={entry.path} view={view} entry={entry} t={t} civitaiEnabled={civitaiEnabled} currentFamily={currentFamily} currentAnimaLayout={currentAnimaLayout}
                      cacheRev={coverRev} selected={Boolean(selectedMap.get(entry.path))} active={activeEntry?.path === entry.path}
                      onCardClick={() => handleCardClick(entry)} onStar={() => onFavoriteChange(entry.path, !entry.favorite)}
                      onCopyTrigger={(tr) => void copyTrigger(tr)}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>

          {rightOpen && (
            <aside className="flex w-56 shrink-0 flex-col gap-2.5 overflow-y-auto border-l border-line-subtle bg-sunken p-3">
              {activeEntry ? (
                <>
                  <div className={activeSel ? "rounded-card ring-2 ring-focus-ring ring-offset-2 ring-offset-raised" : ""}>
                    <LoraThumb key={activeEntry.path} entry={activeEntry} large selected={Boolean(activeSel)} civitaiEnabled={civitaiEnabled} cacheRev={coverRev}>
                      {activeSel && (
                        <span className="absolute top-2 left-2 z-10 flex h-6 items-center gap-1 rounded-control border border-fg-strong bg-accent-solid px-2 text-2xs font-semibold text-fg-on-accent shadow-md">
                          <Check aria-hidden="true" className="h-icon-sm w-icon-sm" strokeWidth={3} />{t.loraSelected}
                        </span>
                      )}
                    </LoraThumb>
                  </div>
                  <div>
                    <div className="flex items-start gap-1.5">
                      <div className="min-w-0 flex-1 text-sm font-semibold break-words text-fg-strong">{activeEntry.name}</div>
                      {activeIncompatible && (
                        <span role="img" aria-label={t.loraIncompatibleHint} title={t.loraIncompatibleHint} className="mt-0.5 shrink-0 text-fg-warning">
                          <AlertTriangle aria-hidden="true" className="h-icon-md w-icon-md" />
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-2xs break-all text-fg-subtle">{activeEntry.relativePath || activeEntry.path}</div>
                  </div>
                  {!activeEntry.missing && (
                    <div className="flex items-center gap-1.5">
                      <button type="button" disabled={coverBusy} onClick={() => void chooseCover()}
                        className="ds-focus-ring inline-flex h-control-md min-w-0 flex-1 items-center justify-center gap-1 rounded-control border border-line-control bg-state-hover px-2 text-2xs font-medium text-fg hover:bg-state-active disabled:opacity-50"
                      >
                        <ImagePlus aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0" />
                        <span className="truncate">{activeEntry.hasCustomCover ? t.loraReplaceCover : t.loraSetCover}</span>
                      </button>
                      {activeEntry.hasCustomCover && (
                        <button type="button" disabled={coverBusy} onClick={() => void resetCover()} title={t.loraResetCover} aria-label={t.loraResetCover}
                          className="ds-focus-ring grid h-control-md w-control-md shrink-0 place-items-center rounded-control border border-line-control bg-state-hover text-fg-muted hover:bg-state-active hover:text-fg-strong disabled:opacity-50"
                        >
                          <RotateCcw aria-hidden="true" className="h-icon-sm w-icon-sm" />
                        </button>
                      )}
                    </div>
                  )}
                  {activeEntry.missing && <div className="rounded-control border border-line-danger bg-danger-soft px-2 py-1.5 text-2xs text-fg-danger">⚠ {t.loraMissingHint}</div>}
                  <div className="space-y-1 text-2xs">
                    <DetailRow label={t.loraBaseModel} value={<span className={BASE_TAG[loraLayoutKey(activeEntry)] ?? "text-fg"}>{baseLabel(loraLayoutKey(activeEntry), t)}</span>} />
                    {currentFamily && (() => {
                      const c = loraCompatStatus(activeEntry.baseModel, currentFamily, activeEntry.animaLayout, currentAnimaLayout);
                      const autoRemap = c === "ok" && activeEntry.baseModel === "anima" && loraLayoutKey(activeEntry) === "anima" && currentAnimaLayout === "anima29";
                      return (
                        <DetailRow
                          label={currentModelLabel ?? t.loraMatchCurrent}
                          value={c === "none" || activeEntry.missing ? <span className="text-fg-subtle">—</span>
                            : c === "ok" ? <span className="text-fg-success">✓ {autoRemap ? t.loraCompatibleRemap : t.loraCompatible}</span>
                            : <span className="text-fg-danger">✕ {t.loraIncompatible}</span>}
                        />
                      );
                    })()}
                    <DetailRow label={t.loraSortSize} value={formatBytes(activeEntry.sizeBytes)} />
                    <DetailRow label={t.loraSortModified} value={activeEntry.modified || "—"} />
                    {activeCivitai?.pageUrl && (
                      <DetailRow
                        label={t.settingsCivitai}
                        value={
                          <button type="button" onClick={() => void api.openExternalUrl(activeCivitai.pageUrl)} title={t.loraOpenCivitai} className="ds-focus-ring flex w-full min-w-0 items-center justify-end gap-1 text-fg-accent hover:text-fg-strong">
                            <span className="min-w-0 truncate">{activeCivitai.modelName || t.loraOpenCivitai}</span>
                            <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                          </button>
                        }
                      />
                    )}
                  </div>
                  <div>
                    <div className="mb-1 text-2xs font-medium tracking-wider text-fg-subtle uppercase">{t.loraTriggers}</div>
                    {detailTriggers.length ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap gap-1">
                          {detailTriggers.map((tr) => (
                            <button key={tr} type="button" onClick={() => void copyTrigger(tr)} title={t.loraCopyTrigger} aria-label={t.loraCopyTriggerAria.replace("{text}", tr)} className="ds-focus-ring rounded-chip border border-line-accent bg-accent-subtle px-1.5 py-0.5 font-mono text-2xs text-fg-accent hover:bg-accent-soft">
                              {tr}
                            </button>
                          ))}
                        </div>
                        <button type="button" onClick={() => void copyTrigger(detailTriggers.join(", "))} title={t.loraCopyAllTriggers}
                          className="ds-focus-ring inline-flex h-control-sm w-full items-center justify-center gap-1 rounded-control border border-line-control bg-state-hover px-2 text-2xs font-medium text-fg hover:bg-state-active"
                        >
                          <Copy aria-hidden="true" className="h-3 w-3 shrink-0" />{t.loraCopyAllTriggers}
                        </button>
                      </div>
                    ) : <div className="text-2xs text-fg-subtle">{t.loraNoTriggers}</div>}
                  </div>
                </>
              ) : <div className="py-8 text-center text-2xs text-fg-subtle">{t.loraDetails}</div>}
            </aside>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-subtle bg-sunken px-3 py-2">
          <div className="min-w-0 flex-1">
            {feedback && (
              <span role={feedback.kind === "error" ? "alert" : "status"} className={`block break-words text-2xs ${feedback.kind === "error" ? "text-fg-danger" : "text-fg-success"}`}>
                {feedback.text}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="ds-focus-ring rounded-control border border-line-control bg-state-hover px-3 py-1.5 text-xs font-medium text-fg hover:bg-state-active">{t.cancel}</button>
            <button type="button" onClick={commitAndClose} className="ds-focus-ring rounded-control bg-accent-solid px-3 py-1.5 text-xs font-semibold text-fg-on-accent hover:bg-accent-solid-hover">{t.loraDone}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-2/5 shrink-0 break-words text-fg-subtle">{label}</span>
      <span className="min-w-0 flex-1 text-right text-fg">{value}</span>
    </div>
  );
}

function FilterItem({ active, label, count, onClick }: { active: boolean; label: string; count?: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`ds-focus-ring flex w-full items-center justify-between rounded-control px-2 py-1 text-left text-xs transition ${active ? "bg-accent-soft font-medium text-fg-strong" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}>
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="ml-1 shrink-0 text-2xs text-fg-subtle">{count}</span>}
    </button>
  );
}

function LoraItem({
  view, entry, t, civitaiEnabled, currentFamily, currentAnimaLayout, cacheRev, selected, active, onCardClick, onStar, onCopyTrigger,
}: {
  view: "grid" | "list"; entry: LoraIndexEntry; t: TranslationDict; civitaiEnabled: boolean; currentFamily?: string; currentAnimaLayout?: string; cacheRev: number;
  selected: boolean; active: boolean; onCardClick: () => void; onStar: () => void; onCopyTrigger: (trigger: string) => void;
}) {
  const incompatible = !entry.missing && loraCompatStatus(entry.baseModel, currentFamily, entry.animaLayout, currentAnimaLayout) === "bad";
  const star = (
    <button type="button" onClick={(e) => { e.stopPropagation(); onStar(); }} aria-label={t.loraFavorites} title={entry.favorite ? "★" : "☆"}
      className={`ds-focus-ring pointer-events-auto absolute top-1.5 right-1.5 z-10 grid h-control-sm w-control-sm place-items-center rounded-control bg-scrim backdrop-blur-sm hover:bg-canvas ${entry.favorite ? "text-fg-warning" : "text-fg"}`}
    >
      <Star aria-hidden="true" className="h-icon-sm w-icon-sm" fill={entry.favorite ? "currentColor" : "none"} />
    </button>
  );
  const tagKey = loraLayoutKey(entry);
  const tagCls = entry.missing ? "text-fg-danger" : BASE_TAG[tagKey] ?? "text-fg";
  const tagText = entry.missing ? t.loraMissing : baseLabel(tagKey, t);
  const shellCls = `group relative rounded-card border transition ${view === "grid" ? "p-1" : "flex items-center gap-3 p-1.5"} ${
    selected ? "border-line-accent bg-accent-soft ring-2 ring-focus-ring" : "border-transparent bg-surface hover:bg-state-hover"
  } ${active && !selected ? "ring-1 ring-line-strong" : ""} ${entry.missing ? "opacity-80" : ""}`;

  return (
    <div className={shellCls}>
      <button type="button" aria-pressed={!entry.missing && selected} aria-label={entry.name} title={entry.name} onClick={onCardClick}
        className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
      />
      <div className={view === "grid" ? "pointer-events-none relative" : "pointer-events-none relative flex flex-1 items-center gap-3"}>
        {view === "grid" ? (
          <>
            <LoraThumb entry={entry} selected={selected} civitaiEnabled={civitaiEnabled} cacheRev={cacheRev}>
              {star}
              {incompatible && (
                <span role="img" aria-label={t.loraIncompatibleHint} title={t.loraIncompatibleHint} className="absolute top-1.5 right-9 z-10 grid h-control-sm w-control-sm place-items-center rounded-control bg-scrim text-fg-warning backdrop-blur-sm">
                  <AlertTriangle aria-hidden="true" className="h-icon-sm w-icon-sm" />
                </span>
              )}
              <span className={`absolute top-1.5 left-1.5 z-10 flex h-5 items-center justify-center rounded-control border text-2xs font-semibold ${selected ? "gap-1 border-fg-strong bg-accent-solid px-1.5 text-fg-on-accent shadow-md" : "w-5 border-line-strong bg-scrim text-transparent"}`}>
                <Check aria-hidden="true" className="h-3 w-3" strokeWidth={3} />{selected && <span>{t.loraSelected}</span>}
              </span>
              <span className={`absolute bottom-1.5 left-1.5 z-10 rounded-pill bg-scrim px-1.5 py-0.5 text-2xs font-semibold backdrop-blur-sm ${tagCls}`}>{tagText}</span>
              {!entry.missing && entry.triggers.length > 0 && (
                <div className="absolute inset-x-0 bottom-0 z-10 flex flex-wrap gap-1 bg-scrim px-1.5 pt-2 pb-1.5 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                  {entry.triggers.slice(0, 3).map((tr) => (
                    <button key={tr} type="button" onClick={(e) => { e.stopPropagation(); onCopyTrigger(tr); }} title={t.loraCopyTrigger} aria-label={t.loraCopyTriggerAria.replace("{text}", tr)}
                      className="ds-focus-ring pointer-events-auto rounded-chip border border-line-accent bg-raised px-1 font-mono text-2xs text-fg-accent hover:bg-accent-soft"
                    >{tr}</button>
                  ))}
                </div>
              )}
            </LoraThumb>
            <div className="px-0.5 pt-1.5 pb-0.5">
              <div className="truncate text-xs font-semibold text-fg-strong" title={entry.name}>{entry.name}</div>
              <div className="mt-0.5 flex justify-between gap-1 text-2xs text-fg-subtle">
                <span className="truncate">{entry.folder || t.loraFolderRoot}/</span>
                <span className="shrink-0">{formatBytes(entry.sizeBytes)}</span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="relative w-11 shrink-0">
              <LoraThumb entry={entry} rounded="rounded-control" selected={selected} civitaiEnabled={civitaiEnabled} cacheRev={cacheRev}>
                {star}
                <span className={`absolute top-1 left-1 z-10 grid h-4 w-4 place-items-center rounded-chip border ${selected ? "border-fg-strong bg-accent-solid text-fg-on-accent" : "border-line-strong bg-scrim text-transparent"}`}>
                  <Check aria-hidden="true" className="h-2.5 w-2.5" strokeWidth={3} />
                </span>
              </LoraThumb>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 truncate text-xs font-semibold text-fg-strong">
                {selected && <Check aria-hidden="true" className="h-3 w-3 shrink-0 text-fg-accent" strokeWidth={3} />}
                <span className="truncate">{entry.name}</span>
                {incompatible && (
                  <span role="img" aria-label={t.loraIncompatibleHint} title={t.loraIncompatibleHint} className="shrink-0 text-fg-warning">
                    <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                  </span>
                )}
              </div>
              <div className="truncate text-2xs text-fg-subtle">
                {entry.folder || t.loraFolderRoot}/ · {formatBytes(entry.sizeBytes)} · <span className={tagCls}>{tagText}</span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
