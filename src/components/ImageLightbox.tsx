import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, X } from "lucide-react";
import type { TranslationDict } from "../i18n";
import type { GalleryItem } from "../types";

const ICON_BTN = "ds-focus-ring inline-flex h-control-sm w-control-sm items-center justify-center rounded-control text-fg-muted transition hover:bg-state-hover hover:text-fg-strong";
const NAV_BTN = "ds-focus-ring absolute z-10 inline-flex h-control-lg w-control-lg items-center justify-center rounded-pill border border-line-strong bg-surface text-fg shadow-lg transition hover:bg-state-active hover:text-fg-strong";

export function ImageLightbox({
  item, gallery, t, onSelect, onClose, onItemContextMenu, menuOpen = false,
}: {
  item: GalleryItem; gallery: GalleryItem[]; t: TranslationDict;
  onSelect: (item: GalleryItem) => void; onClose: () => void;
  onItemContextMenu?: (item: GalleryItem, x: number, y: number) => void; menuOpen?: boolean;
}) {
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef({ x: 0, y: 0, panX: 0, panY: 0, moved: false });
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const idx = gallery.findIndex((g) => g.id === item.id);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < gallery.length - 1;
  const resetView = useCallback(() => { setZoom(null); setPan({ x: 0, y: 0 }); }, []);
  const stepZoom = useCallback((delta: number) => {
    setZoom((z) => {
      const next = Math.min(4, Math.max(0.5, Math.round(((z ?? 1) + delta) * 100) / 100));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  useEffect(() => { resetView(); }, [item.id, resetView]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (menuOpen) return;
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); if (hasPrev) onSelect(gallery[idx - 1]); }
      else if (e.key === "ArrowRight") { e.preventDefault(); if (hasNext) onSelect(gallery[idx + 1]); }
      else if (e.key === "0") resetView();
      else if (e.key === "+" || e.key === "=") stepZoom(0.25);
      else if (e.key === "-") stepZoom(-0.25);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [gallery, hasNext, hasPrev, idx, menuOpen, onClose, onSelect, resetView, stepZoom]);

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); stepZoom(e.deltaY < 0 ? 0.2 : -0.2); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stepZoom]);

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragging) return;
    setDragging(false);
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  return (
    <div ref={overlayRef} role="dialog" aria-modal="true" aria-label={item.fileName} className="fixed inset-0 z-50 flex flex-col bg-scrim backdrop-blur-xs"
      onPointerDown={() => { dragOrigin.current.moved = false; }}
      onClick={() => { if (dragOrigin.current.moved) { dragOrigin.current.moved = false; return; } onClose(); }}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-line-subtle bg-canvas px-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex min-w-0 items-center gap-2.5 text-xs">
          <span className="truncate font-medium text-fg-strong">{item.fileName}</span>
          {item.meta && <span className="shrink-0 font-mono text-fg-muted">{item.meta.width}×{item.meta.height}</span>}
          {idx >= 0 && gallery.length > 1 && <span className="shrink-0 font-mono text-fg-subtle">{idx + 1} / {gallery.length}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => stepZoom(-0.25)} className={ICON_BTN} aria-label={t.zoomOut}><Minus aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
          <button type="button" onClick={resetView} title={t.zoomFit} className="ds-focus-ring min-w-16 rounded-control border border-line-control bg-sunken px-2 py-1 font-mono text-xs text-fg transition hover:bg-state-hover">
            {zoom === null ? t.zoomFit : `${Math.round(zoom * 100)}%`}
          </button>
          <button type="button" onClick={() => stepZoom(0.25)} className={ICON_BTN} aria-label={t.zoomIn}><Plus aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
          {zoom !== null && <button type="button" onClick={resetView} className={ICON_BTN} aria-label={t.zoomFit} title={t.zoomFit}><Maximize2 aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>}
          <div className="mx-1 h-4 w-px bg-line-subtle" />
          <button type="button" onClick={onClose} className={ICON_BTN} aria-label={t.close}><X aria-hidden="true" className="h-icon-md w-icon-md" /></button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 select-none">
        {hasPrev && (
          <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(gallery[idx - 1]); }} className={`${NAV_BTN} left-3`} aria-label={t.prevImage}>
            <ChevronLeft aria-hidden="true" className="h-icon-lg w-icon-lg" />
          </button>
        )}
        <img
          src={convertFileSrc(item.filePath)} alt={item.fileName} draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            if (dragOrigin.current.moved) { dragOrigin.current.moved = false; return; }
            if (zoom === null) setZoom(1.5); else resetView();
          }}
          onContextMenu={(e) => { if (onItemContextMenu) { e.preventDefault(); e.stopPropagation(); onItemContextMenu(item, e.clientX, e.clientY); } }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            dragOrigin.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y, moved: false };
            if (zoom !== null) { setDragging(true); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            const dx = e.clientX - dragOrigin.current.x, dy = e.clientY - dragOrigin.current.y;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragOrigin.current.moved = true;
            setPan({ x: dragOrigin.current.panX + dx, y: dragOrigin.current.panY + dy });
          }}
          onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}
          className={`rounded-card border border-line-subtle shadow-2xl ${
            zoom === null ? "max-h-full max-w-full cursor-zoom-in object-contain" : dragging ? "max-h-none max-w-none cursor-grabbing" : "max-h-none max-w-none cursor-grab"
          }`}
          style={zoom === null ? undefined : { transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`, transformOrigin: "center center" }}
        />
        {hasNext && (
          <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(gallery[idx + 1]); }} className={`${NAV_BTN} right-3`} aria-label={t.nextImage}>
            <ChevronRight aria-hidden="true" className="h-icon-lg w-icon-lg" />
          </button>
        )}
      </div>
    </div>
  );
}
