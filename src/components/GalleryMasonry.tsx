import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { TranslationDict } from "../i18n";
import type { GalleryItem } from "../types";

export function GalleryMasonry({
  items, activeId, t, onOpen, onItemContextMenu,
}: {
  items: GalleryItem[]; activeId?: string | null; t: TranslationDict;
  onOpen: (item: GalleryItem) => void;
  onItemContextMenu?: (item: GalleryItem, x: number, y: number) => void;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [colCount, setColCount] = useState(4);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const update = (w: number) => {
      const next = w <= 0 ? 4 : Math.max(2, Math.min(7, Math.floor((w + 12) / 262)));
      setColCount((prev) => (prev === next ? prev : next));
    };
    update(el.clientWidth);
    const observer = new ResizeObserver((entries) => { for (const e of entries) update(e.contentRect.width); });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = useMemo(() => {
    const cols: GalleryItem[][] = Array.from({ length: colCount }, () => []);
    const heights = new Array<number>(colCount).fill(0);
    for (const item of items) {
      let shortest = 0;
      for (let i = 1; i < colCount; i++) if (heights[i] < heights[shortest]) shortest = i;
      cols[shortest].push(item);
      const w = item.meta?.width, h = item.meta?.height;
      heights[shortest] += (w && h && w > 0 && h > 0 ? Math.max(0.35, Math.min(3.0, h / w)) : 1.25) + 0.24;
    }
    return cols;
  }, [items, colCount]);

  return (
    <div className="flex-1 overflow-y-auto p-4">
      <div ref={innerRef} className="flex w-full items-start gap-3">
        {columns.map((col, colIndex) => (
          <div key={colIndex} className="flex min-w-0 flex-1 flex-col gap-3">
            {col.map((item) => (
              <div
                key={item.id}
                onContextMenu={(e) => { if (onItemContextMenu) { e.preventDefault(); e.stopPropagation(); onItemContextMenu(item, e.clientX, e.clientY); } }}
                className={`group relative flex flex-col overflow-hidden rounded-overlay border bg-surface transition hover:border-line-accent ${
                  activeId === item.id ? "border-line-accent" : "border-line-subtle"
                }`}
              >
                <button type="button" onClick={() => onOpen(item)} aria-label={item.fileName} className="ds-focus-ring block w-full overflow-hidden bg-sunken text-left">
                  <img
                    src={convertFileSrc(item.filePath)} alt={item.fileName}
                    width={item.meta?.width || undefined} height={item.meta?.height || undefined}
                    loading="lazy" decoding="async"
                    className="block h-auto w-full transition duration-200 group-hover:scale-[1.02]"
                  />
                </button>
                <div className="space-y-1 p-2">
                  <div className="truncate text-sm font-medium text-fg">{item.meta?.modelLabel ?? item.fileName}</div>
                  <div className="truncate text-xs text-fg-subtle">{item.meta?.prompt || t.noMetadata}</div>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
