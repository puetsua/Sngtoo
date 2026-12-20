import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  label?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  onSelect?: () => void;
}

export interface ContextMenuState { x: number; y: number; items: ContextMenuItem[] }

export function ContextMenu({ menu, onClose }: { menu: ContextMenuState | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const swallow = (close: boolean) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (close) onClose();
  };

  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 z-[119]" onMouseDown={swallow(false)} onClick={swallow(true)} onContextMenu={swallow(true)} />
      <div
        ref={ref} role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}
        className="fixed z-[120] min-w-[180px] rounded-card border border-line-strong bg-raised p-1 shadow-2xl"
      >
        {menu.items.map((item, idx) =>
          item.separator ? (
            <div key={`sep-${idx}`} role="separator" className="my-1 border-t border-line-subtle" />
          ) : (
            <button
              key={`${item.label}-${idx}`} type="button" role="menuitem" disabled={item.disabled}
              onClick={() => { if (!item.disabled) { onClose(); item.onSelect?.(); } }}
              className={`ds-focus-ring flex w-full items-center justify-between gap-3 rounded-control px-2.5 py-1.5 text-xs whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-40 ${
                item.danger
                  ? "text-fg-danger hover:bg-danger-soft disabled:hover:bg-transparent"
                  : "text-fg hover:bg-accent-soft hover:text-fg-strong disabled:hover:bg-transparent disabled:hover:text-fg"
              }`}
            >
              <span>{item.label}</span>
              {item.shortcut && <span className="shrink-0 font-mono text-2xs text-fg-subtle">{item.shortcut}</span>}
            </button>
          )
        )}
      </div>
    </>
  );
}
