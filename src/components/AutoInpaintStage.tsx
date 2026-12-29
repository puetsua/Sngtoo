import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from "react";
import { Upload, X } from "lucide-react";
import type { TranslationDict } from "../i18n";
import { readImageFile, useClipboardImagePaste } from "../utils/canvasUtils";

export function AutoInpaintStage({
  t,
  imageSrc,
  imageAlt,
  imageTitle,
  stageRef,
  onUploadImage,
  onClearImage,
  onImageClick,
  onPointerMove,
  onPointerLeave,
  onContextMenu,
  hud,
  children,
}: {
  t: TranslationDict;
  imageSrc: string | null;
  imageAlt?: string;
  imageTitle?: string;
  stageRef: Ref<HTMLDivElement>;
  onUploadImage: (dataUrl: string, width: number, height: number) => void;
  onClearImage: () => void;
  onImageClick?: () => void;
  onPointerMove?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLImageElement>) => void;
  hud?: ReactNode;
  children?: ReactNode;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [nat, setNat] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const img = imgRef.current;
    if (imageSrc && img && img.complete && img.naturalWidth > 0) {
      setNat({ w: img.naturalWidth, h: img.naturalHeight });
    } else {
      setNat({ w: 0, h: 0 });
    }
  }, [imageSrc]);

  const handleFile = useCallback((file: File) => readImageFile(file, onUploadImage), [onUploadImage]);
  useClipboardImagePaste(true, handleFile);

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragOver(true); },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]); },
  };
  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept="image/*"
      aria-label={t.loadInpaintTitle}
      className="hidden"
      onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ""; }}
    />
  );

  if (!imageSrc) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6" {...dropHandlers}>
        {fileInput}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className={`ds-focus-ring flex w-96 flex-col items-center gap-2 rounded-overlay border border-dashed px-8 py-12 text-center transition ${dragOver ? "border-line-accent bg-accent-subtle" : "border-line-strong bg-surface hover:border-line-accent hover:bg-accent-subtle"}`}
        >
          <Upload aria-hidden="true" className="h-7 w-7 text-fg-accent" />
          <div className="text-sm font-medium text-fg">{t.loadInpaintTitle}</div>
          <div className="text-xs text-fg-subtle">{t.loadInpaintDesc}</div>
        </button>
      </div>
    );
  }

  const actionBtn = "ds-focus-ring inline-flex items-center gap-1 rounded-control border border-line-control px-2 py-1 text-xs text-fg hover:bg-state-hover disabled:opacity-40";

  return (
    <div className="flex min-h-0 flex-1 flex-col" {...dropHandlers}>
      <div className="flex flex-wrap items-center justify-end gap-1.5 border-b border-line-subtle bg-surface px-4 py-2">
        {nat.w > 0 && <span className="font-mono text-sm text-fg-muted">{nat.w}×{nat.h}</span>}
        {fileInput}
        <button type="button" onClick={() => fileRef.current?.click()} className={actionBtn}>
          <Upload aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.replace}
        </button>
        <button type="button" onClick={onClearImage} title={t.clearPreview} aria-label={t.clearPreview} className={actionBtn}>
          <X aria-hidden="true" className="h-icon-sm w-icon-sm" />
        </button>
      </div>
      <div className={`relative flex min-h-0 flex-1 items-center justify-center p-5 ${dragOver ? "ring-2 ring-inset ring-focus-ring" : ""}`}>
        <div ref={stageRef} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} className="group relative flex h-full w-full items-center justify-center">
          <img
            ref={imgRef}
            src={imageSrc}
            alt={imageAlt ?? ""}
            title={imageTitle}
            onClick={onImageClick}
            onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onContextMenu={onContextMenu}
            className={`h-full w-full object-contain drop-shadow-2xl ${onImageClick ? "cursor-zoom-in" : ""}`}
          />
          {children}
        </div>
        {hud}
      </div>
    </div>
  );
}
