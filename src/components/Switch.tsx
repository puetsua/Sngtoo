import { Loader2 } from "lucide-react";

export type SwitchSize = "sm" | "md" | "lg";

const SIZES: Record<SwitchSize, { root: string; track: string; thumb: string; travel: string; spinner: string }> = {
  sm: { root: "w-[32px]", track: "h-[16px] w-[28px]", thumb: "h-[12px] w-[12px]", travel: "translate-x-[12px]", spinner: "h-[10px] w-[10px]" },
  md: { root: "w-[36px]", track: "h-[20px] w-[36px]", thumb: "h-[16px] w-[16px]", travel: "translate-x-[16px]", spinner: "h-[12px] w-[12px]" },
  lg: { root: "w-[44px]", track: "h-[24px] w-[44px]", thumb: "h-[20px] w-[20px]", travel: "translate-x-[20px]", spinner: "h-[14px] w-[14px]" },
};

export function Switch({
  checked, onChange, label, disabled = false, loading = false, size = "md",
}: {
  checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; loading?: boolean; size?: SwitchSize;
}) {
  const dims = SIZES[size];
  const blocked = disabled || loading;
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label}
      aria-busy={loading || undefined} aria-disabled={blocked || undefined} disabled={disabled}
      onClick={() => { if (!blocked) onChange(!checked); }}
      className={`ds-focus-ring relative inline-flex h-control-sm shrink-0 items-center justify-center rounded-pill transition-opacity ${
        disabled ? "cursor-not-allowed opacity-60" : loading ? "cursor-wait" : "cursor-pointer"
      } ${dims.root}`}
    >
      <span
        data-part="track" aria-hidden="true"
        className={`relative inline-flex items-center rounded-pill transition ${dims.track} ${checked ? "bg-accent" : "bg-control-off"} ${blocked ? "" : "group-hover:brightness-110"}`}
      >
        <span
          data-part="thumb"
          className={`absolute top-[2px] left-[2px] inline-flex items-center justify-center rounded-pill bg-fg-strong shadow-sm transition-transform ${dims.thumb} ${checked ? dims.travel : "translate-x-0"}`}
        >
          {loading && <Loader2 aria-hidden="true" className={`animate-spin text-accent-solid ${dims.spinner}`} />}
        </span>
      </span>
    </button>
  );
}
