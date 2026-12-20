export const PROMPT_WEIGHT_STEP = 0.05;
const MIN_WEIGHT = 0.05;
const WEIGHT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

interface WeightedGroup { open: number; close: number; content: string; weight: number; explicit: boolean }

function parseGroupAt(text: string, open: number): WeightedGroup | null {
  if (text[open] !== "(") return null;
  let depth = 0, close = -1;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) { close = i; break; }
  }
  if (close === -1) return null;
  const inside = text.slice(open + 1, close);
  let d = 0, colon = -1;
  for (let i = 0; i < inside.length; i++) {
    if (inside[i] === "(") d++;
    else if (inside[i] === ")") d = Math.max(0, d - 1);
    else if (inside[i] === ":" && d === 0) colon = i;
  }
  if (colon !== -1) {
    const rawW = inside.slice(colon + 1).trim();
    const content = inside.slice(0, colon).trim();
    if (WEIGHT_RE.test(rawW) && content) return { open, close, content, weight: Number.parseFloat(rawW), explicit: true };
  }
  return { open, close, content: inside.trim(), weight: 1.1, explicit: false };
}

function findEnclosing(value: string, start: number, end: number): WeightedGroup | null {
  let depth = 0;
  for (let i = start - 1; i >= 0; i--) {
    if (value[i] === ")") depth++;
    else if (value[i] === "(") {
      if (depth > 0) { depth--; continue; }
      const g = parseGroupAt(value, i);
      if (!g || g.close < end - 1) continue;
      if (g.explicit) return g;
      return g.content && value.slice(start, end).trim() === g.content ? g : null;
    }
  }
  return null;
}

function stepWeight(w: number, delta: number): number {
  const next = Math.round((w + delta) * 100) / 100;
  if (w < 0) return Math.min(0, next);
  if (w === 0) return Math.max(0, next);
  if (w < MIN_WEIGHT) return delta < 0 ? Math.max(0, next) : Math.max(MIN_WEIGHT, next);
  return Math.max(MIN_WEIGHT, next);
}

const fmt = (w: number) => String(Math.round(w * 100) / 100);
const replaceGroup = (value: string, g: WeightedGroup, w: number) => {
  const rep = w === 1 ? g.content : `(${g.content}:${fmt(w)})`;
  return { value: value.slice(0, g.open) + rep + value.slice(g.close + 1), selStart: g.open, selEnd: g.open + rep.length };
};

export function adjustPromptWeight(value: string, selStart: number, selEnd: number, delta: number) {
  const start = Math.max(0, Math.min(selStart, selEnd, value.length));
  const end = Math.max(0, Math.min(Math.max(selStart, selEnd), value.length));
  if (start === end) return null;
  const raw = value.slice(start, end);
  const coreStart = start + (raw.length - raw.trimStart().length);
  const coreEnd = end - (raw.length - raw.trimEnd().length);
  if (coreStart >= coreEnd) return null;

  if (value[coreStart] === "(") {
    const g = parseGroupAt(value, coreStart);
    if (g && g.close === coreEnd - 1 && g.content) return replaceGroup(value, g, stepWeight(g.weight, delta));
  }
  const enc = findEnclosing(value, coreStart, coreEnd);
  if (enc) return replaceGroup(value, enc, stepWeight(enc.weight, delta));

  const rep = `(${value.slice(coreStart, coreEnd)}:${fmt(stepWeight(1, delta))})`;
  return { value: value.slice(0, coreStart) + rep + value.slice(coreEnd), selStart: coreStart, selEnd: coreStart + rep.length };
}
