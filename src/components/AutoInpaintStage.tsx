import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from "react";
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
  const [dragOver, setDragOver] = useState(false);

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

  const cornerBtn = "ds-focus-ring inline-flex min-h-control-md items-center gap-1.5 rounded-control border border-line-control bg-raised px-2.5 py-1 text-xs font-medium text-fg shadow-md transition hover:bg-state-hover hover:text-fg-strong";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" {...dropHandlers}>
      {fileInput}
      <div className="absolute top-3 right-4 z-10 flex items-center gap-1.5">
        <button type="button" onClick={() => fileRef.current?.click()} className={cornerBtn}>
          <Upload aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.replace}
        </button>
        <button type="button" onClick={onClearImage} title={t.clearPreview} aria-label={t.clearPreview} className="ds-focus-ring inline-flex h-control-md w-control-md items-center justify-center rounded-control border border-line-control bg-raised text-fg shadow-md transition hover:bg-state-hover hover:text-fg-strong">
          <X aria-hidden="true" className="h-icon-sm w-icon-sm" />
        </button>
      </div>
      <div className={`relative flex min-h-0 flex-1 items-center justify-center px-5 pt-14 pb-5 ${dragOver ? "ring-2 ring-inset ring-focus-ring" : ""}`}>
        <div ref={stageRef} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} className="group relative flex h-full w-full items-center justify-center">
          <img
            src={imageSrc}
            alt={imageAlt ?? ""}
            title={imageTitle}
            onClick={onImageClick}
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
