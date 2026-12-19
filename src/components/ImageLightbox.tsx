import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minus,
  Plus,
  X,
} from "lucide-react";
import type { TranslationDict } from "../i18n";
import type { GalleryItem } from "../types";

interface Props {
  item: GalleryItem;
  gallery: GalleryItem[];
  t: TranslationDict;
  onSelect: (item: GalleryItem) => void;
  onClose: () => void;
  onItemContextMenu?: (item: GalleryItem, x: number, y: number) => void;
  menuOpen?: boolean;
}

export function ImageLightbox({
  item,
  gallery,
  t,
  onSelect,
  onClose,
  onItemContextMenu,
  menuOpen = false,
}: Props) {
  // null = fit to viewport; number = explicit zoom multiplier relative to natural/fit scale
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef({ x: 0, y: 0, panX: 0, panY: 0, moved: false });

  const idx = gallery.findIndex((g) => g.id === item.id);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < gallery.length - 1;

  const resetView = useCallback(() => {
    setZoom(null);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    resetView();
  }, [item.id, resetView]);

  const goPrev = useCallback(() => {
    if (hasPrev) onSelect(gallery[idx - 1]);
  }, [gallery, hasPrev, idx, onSelect]);

  const goNext = useCallback(() => {
    if (hasNext) onSelect(gallery[idx + 1]);
  }, [gallery, hasNext, idx, onSelect]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (menuOpen) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "0") {
        resetView();
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(4, Math.round(((z ?? 1) + 0.25) * 100) / 100));
      } else if (e.key === "-") {
        setZoom((z) => {
          const next = Math.round(((z ?? 1) - 0.25) * 100) / 100;
          if (next <= 0.5) return 0.5;
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [goNext, goPrev, menuOpen, onClose, resetView]);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const stepZoom = useCallback((delta: number) => {
    setZoom((z) => {
      const base = z ?? 1;
      const next = Math.min(4, Math.max(0.5, Math.round((base + delta) * 100) / 100));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 0.2 : -0.2);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stepZoom]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragOrigin.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
      moved: false,
    };
    if (zoom !== null) {
      setDragging(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - dragOrigin.current.x;
    const dy = e.clientY - dragOrigin.current.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragOrigin.current.moved = true;
    }
    setPan({
      x: dragOrigin.current.panX + dx,
      y: dragOrigin.current.panY + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragging) {
      setDragging(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleImageClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (dragOrigin.current.moved) {
      dragOrigin.current.moved = false;
      return;
    }
    if (zoom === null) {
      setZoom(1.5);
    } else {
      resetView();
    }
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex flex-col bg-black/92 backdrop-blur-xs"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div
        className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-white/8 bg-[#0f1116]/90 px-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-2.5 text-xs">
          <span className="truncate font-medium text-zinc-100">
            {item.fileName}
          </span>
          {item.meta && (
            <span className="shrink-0 font-mono text-zinc-400">
              {item.meta.width}×{item.meta.height}
            </span>
          )}
          {idx >= 0 && gallery.length > 1 && (
            <span className="shrink-0 font-mono text-zinc-500">
              {idx + 1} / {gallery.length}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => stepZoom(-0.25)}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/8 hover:text-white"
            aria-label="Zoom out"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetView}
            className="min-w-16 rounded-md border border-white/10 bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200 transition hover:bg-white/10"
            title={t.zoomFit}
          >
            {zoom === null ? t.zoomFit : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => stepZoom(0.25)}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/8 hover:text-white"
            aria-label="Zoom in"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {zoom !== null && (
            <button
              type="button"
              onClick={resetView}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/8 hover:text-white"
              title={t.zoomFit}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          <div className="mx-1 h-4 w-px bg-white/10" />
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/8 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 select-none">
        {hasPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            className="absolute left-3 z-10 rounded-full border border-white/12 bg-[#12141a]/85 p-2 text-zinc-200 shadow-lg transition hover:bg-white/15 hover:text-white"
            aria-label="Previous image"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        <img
          src={convertFileSrc(item.filePath)}
          alt={item.fileName}
          draggable={false}
          onClick={handleImageClick}
          onContextMenu={(e) => {
            if (!onItemContextMenu) return;
            e.preventDefault();
            e.stopPropagation();
            onItemContextMenu(item, e.clientX, e.clientY);
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`rounded-lg border border-white/10 shadow-2xl ${
            zoom === null
              ? "max-h-full max-w-full cursor-zoom-in object-contain"
              : dragging
              ? "max-h-none max-w-none cursor-grabbing"
              : "max-h-none max-w-none cursor-grab"
          }`}
          style={
            zoom === null
              ? undefined
              : {
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transformOrigin: "center center",
                }
          }
        />

        {hasNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            className="absolute right-3 z-10 rounded-full border border-white/12 bg-[#12141a]/85 p-2 text-zinc-200 shadow-lg transition hover:bg-white/15 hover:text-white"
            aria-label="Next image"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}
