import { useEffect, useRef, useState } from "react";

const WEIGHT_NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

export function LoraWeightInput({
  value,
  onChange,
  className,
}: {
  value: number;
  onChange: (next: number) => void;
  className?: string;
}) {
  const [text, setText] = useState(() => value.toFixed(2));
  const [focused, setFocused] = useState(false);
  const cancelOnBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setText(value.toFixed(2));
    }
  }, [value, focused]);

  // Strict full-string parse: trailing garbage ("2abc") or partial input
  // ("2.") never commits. Commits happen on blur/Enter only, so Escape
  // can truly cancel by skipping the blur commit.
  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (WEIGHT_NUMBER.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        const clamped = Math.round(Math.min(3, Math.max(-3, parsed)) * 100) / 100;
        onChange(clamped);
        setText(clamped.toFixed(2));
        return;
      }
    }
    setText(value.toFixed(2));
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label="LoRA weight"
      value={text}
      onFocus={(e) => {
        setFocused(true);
        e.currentTarget.select();
      }}
      onChange={(e) => {
        setText(e.target.value);
      }}
      onBlur={() => {
        setFocused(false);
        if (cancelOnBlurRef.current) {
          cancelOnBlurRef.current = false;
          setText(value.toFixed(2));
          return;
        }
        commit(text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          cancelOnBlurRef.current = true;
          setText(value.toFixed(2));
          e.currentTarget.blur();
        }
      }}
      className={
        className ??
        "w-14 rounded border border-white/10 bg-[#0c0d11] px-1.5 py-0.5 text-right font-mono text-xs text-indigo-300 outline-none focus:border-indigo-400/60"
      }
    />
  );
}
