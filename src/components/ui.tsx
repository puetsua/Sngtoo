import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export function ModalShell({
  title,
  icon,
  closeLabel,
  closeDisabled = false,
  onClose,
  widthClass = "w-[520px]",
  maxHeightClass = "",
  headerExtra,
  footer,
  alert = false,
  backdropDismiss = true,
  children,
}: {
  title: string;
  icon?: ReactNode;
  closeLabel: string;
  closeDisabled?: boolean;
  onClose: () => void;
  widthClass?: string;
  maxHeightClass?: string;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  alert?: boolean;
  backdropDismiss?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-xs"
      onClick={backdropDismiss ? onClose : undefined}
    >
      <div
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex max-w-[92vw] flex-col rounded-overlay border border-line-subtle bg-raised shadow-2xl ${widthClass} ${maxHeightClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            {icon}
            <h2 id={titleId} className="truncate text-sm font-semibold text-fg-strong">{title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {headerExtra}
            <button
              type="button"
              disabled={closeDisabled}
              onClick={onClose}
              aria-label={closeLabel}
              className="ds-focus-ring inline-flex h-control-sm w-control-sm items-center justify-center rounded-control text-fg-muted hover:bg-state-hover hover:text-fg-strong disabled:pointer-events-none disabled:opacity-40"
            >
              <X aria-hidden="true" className="h-icon-md w-icon-md" />
            </button>
          </div>
        </div>
        {children}
        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line-subtle px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const decimalsForStep = (step: number) => {
  if (!(step > 0 && step < 1)) return 0;
  const fraction = String(step).split(".")[1] ?? "";
  return Math.min(4, fraction.length);
};

const formatNumber = (value: number, decimals: number) => (decimals > 0 ? value.toFixed(decimals) : String(value));

export function Tooltip({
  content,
  children,
  delayMs = 450,
  className = "",
}: {
  content?: string;
  children: ReactNode;
  delayMs?: number;
  className?: string;
}) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: "bottom" | "top"; arrowLeft: number } | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const hideNow = useCallback(() => {
    clearTimers();
    setOpen(false);
    setCoords(null);
  }, [clearTimers]);

  const scheduleOpen = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open || openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setOpen(true);
    }, delayMs);
  }, [delayMs, open]);

  const scheduleClose = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!open) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
      setCoords(null);
    }, 100);
  }, [open]);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        hideNow();
      }
    };
    const onScrollOrResize = () => hideNow();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, hideNow]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !bubbleRef.current) return;
    const pad = 8;
    const gap = 8;
    const tr = triggerRef.current.getBoundingClientRect();
    const br = bubbleRef.current.getBoundingClientRect();
    const fitsBelow = tr.bottom + gap + br.height <= window.innerHeight - pad;
    const placement: "bottom" | "top" = fitsBelow ? "bottom" : "top";
    const top = placement === "bottom" ? tr.bottom + gap : Math.max(pad, tr.top - br.height - gap);
    const maxLeft = Math.max(pad, window.innerWidth - br.width - pad);
    const left = Math.min(maxLeft, Math.max(pad, tr.left));
    const triggerCenter = tr.left + tr.width / 2;
    const arrowLeft = Math.min(Math.max(10, br.width - 18), Math.max(10, triggerCenter - left - 4));
    setCoords({ top, left, placement, arrowLeft });
  }, [open, content]);

  if (!content) {
    return <span className={className}>{children}</span>;
  }

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={0}
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={scheduleOpen}
        onMouseLeave={scheduleClose}
        onFocus={() => { cancelClose(); setOpen(true); }}
        onBlur={(e) => {
          if (e.relatedTarget instanceof Node && bubbleRef.current?.contains(e.relatedTarget)) return;
          hideNow();
        }}
        className={`ds-focus-ring cursor-help rounded-chip decoration-line-control decoration-dotted underline-offset-4 transition-colors hover:text-fg-strong hover:underline focus-visible:text-fg-strong focus-visible:underline ${open ? "text-fg-strong underline" : ""} ${className}`}
      >
        {children}
      </span>
      {open && createPortal(
        <div
          ref={bubbleRef}
          id={tooltipId}
          role="tooltip"
          tabIndex={-1}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onBlur={(e) => {
            if (e.relatedTarget instanceof Node && (triggerRef.current?.contains(e.relatedTarget) || bubbleRef.current?.contains(e.relatedTarget))) return;
            hideNow();
          }}
          style={{
            top: coords?.top ?? -9999,
            left: coords?.left ?? -9999,
            visibility: coords ? "visible" : "hidden",
          }}
          className="fixed z-50 max-w-60 rounded-control border border-line-strong bg-raised px-2.5 py-1.5 text-xs leading-relaxed text-fg shadow-2xl"
        >
          <span
            aria-hidden="true"
            style={{ left: coords?.arrowLeft ?? 12 }}
            className={`absolute h-2 w-2 rotate-45 border-line-strong bg-raised ${coords?.placement === "top" ? "-bottom-1 border-r border-b" : "-top-1 border-t border-l"}`}
          />
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}

export function FieldTitle({
  children,
  tooltip,
  className = "mb-1 block text-sm text-fg-subtle",
}: {
  children: ReactNode;
  tooltip?: string;
  className?: string;
}) {
  return (
    <span className={className}>
      <Tooltip content={tooltip}>{children}</Tooltip>
    </span>
  );
}

export function SliderField({
  label,
  tooltip,
  valueText,
  value,
  min,
  max,
  editMin,
  editMax,
  step = 1,
  onChange,
  hint,
  className = "",
}: {
  label: string;
  tooltip?: string;
  valueText?: ReactNode;
  value: number;
  min: number;
  max: number;
  // Bounds for click-to-edit numeric entry. These may be wider than the
  // slider thumb range (min/max) but must never exceed the theoretical
  // limits accepted by the backend/workspace; defaults to the slider range.
  editMin?: number;
  editMax?: number;
  step?: number;
  onChange: (next: number) => void;
  hint?: string;
  className?: string;
}) {
  const decimals = decimalsForStep(step);
  const textMin = editMin ?? min;
  const textMax = editMax ?? max;
  return (
    <div className={className}>
      <div className="mb-1 flex items-center justify-between gap-2 text-xs">
        <Tooltip content={tooltip} className="text-fg-muted">{label}</Tooltip>
        <EditableNumber
          value={value}
          onChange={onChange}
          min={textMin}
          max={textMax}
          step={step}
          decimals={decimals}
          allowNegative={textMin < 0}
          ariaLabel={`${label} ${formatNumber(value, decimals)}`}
          displayValue={valueText ?? formatNumber(value, decimals)}
          className="ds-focus-ring -mr-1 inline-flex h-control-sm min-w-8 cursor-text items-center justify-end rounded-chip px-1 font-mono text-fg hover:bg-state-hover"
          inputClassName="ds-focus-ring h-control-sm w-16 rounded-chip border border-line-control bg-sunken px-1.5 text-right font-mono text-xs text-fg-accent"
        />
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        className="ds-focus-ring h-control-sm w-full cursor-pointer"
      />
      {hint && <div className="text-2xs text-fg-subtle">{hint}</div>}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  buttonClassName = "",
}: {
  options: ReadonlyArray<{ value: T; label: ReactNode; title?: string; disabled?: boolean }>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={`flex rounded-control border border-line-subtle bg-sunken p-0.5 ${className}`}>
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.title}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={`ds-focus-ring flex-1 rounded-chip px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              active ? "bg-accent-soft text-fg-strong" : "text-fg-muted hover:bg-state-hover hover:text-fg"
            } ${buttonClassName}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function DraftNumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 0,
  allowNegative = false,
  ariaLabel,
  autoFocus = false,
  onFinish,
  className = "ds-focus-ring w-14 rounded-chip border border-line-control bg-sunken px-1.5 py-0.5 text-right font-mono text-xs text-fg-accent",
}: {
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  allowNegative?: boolean;
  ariaLabel: string;
  autoFocus?: boolean;
  onFinish?: () => void;
  className?: string;
}) {
  const fmt = (n: number) => formatNumber(n, decimals);
  const [text, setText] = useState(() => fmt(value));
  const [focused, setFocused] = useState(false);
  const cancelRef = useRef(false);

  useEffect(() => { if (!focused) setText(fmt(value)); }, [value, focused, decimals]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    const re = decimals > 0
      ? (allowNegative ? /^-?(\d+\.?\d*|\.\d+)$/ : /^(\d+\.?\d*|\.\d+)$/)
      : (allowNegative ? /^-?\d+$/ : /^\d+$/);
    if (re.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        const clamped = Math.min(max, Math.max(min, parsed));
        const snapped = decimals > 0
          ? Math.round(clamped * 10 ** decimals) / 10 ** decimals
          : Math.round(clamped / step) * step;
        const final = Math.min(max, Math.max(min, snapped));
        onChange(final);
        setText(fmt(final));
        return;
      }
    }
    setText(fmt(value));
  };

  return (
    <input
      type="text"
      inputMode={decimals > 0 ? "decimal" : "numeric"}
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      value={text}
      onFocus={(e) => { setFocused(true); e.currentTarget.select(); }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (cancelRef.current) { cancelRef.current = false; setText(fmt(value)); onFinish?.(); return; }
        commit(text);
        onFinish?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") { e.stopPropagation(); cancelRef.current = true; setText(fmt(value)); e.currentTarget.blur(); }
      }}
      className={className}
    />
  );
}

export function EditableNumber({
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 0,
  allowNegative = false,
  ariaLabel,
  displayValue,
  className,
  inputClassName,
}: {
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  allowNegative?: boolean;
  ariaLabel: string;
  displayValue?: ReactNode;
  className: string;
  inputClassName: string;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <DraftNumberInput
        autoFocus
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        step={step}
        decimals={decimals}
        allowNegative={allowNegative}
        ariaLabel={ariaLabel}
        onFinish={() => setEditing(false)}
        className={inputClassName}
      />
    );
  }
  return (
    <button type="button" aria-label={ariaLabel} onClick={() => setEditing(true)} className={className}>
      {displayValue ?? formatNumber(value, decimals)}
    </button>
  );
}
