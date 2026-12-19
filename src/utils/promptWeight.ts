export const PROMPT_WEIGHT_STEP = 0.05;

const MIN_PROMPT_WEIGHT = 0.05;
const DEFAULT_PAREN_WEIGHT = 1.1;
const WEIGHT_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export interface PromptWeightEdit {
  value: string;
  selStart: number;
  selEnd: number;
}

interface WeightedGroup {
  open: number;
  close: number;
  content: string;
  weight: number;
  explicit: boolean;
}

function findMatchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseGroupAt(text: string, open: number): WeightedGroup | null {
  if (text[open] !== "(") return null;
  const close = findMatchingParen(text, open);
  if (close === -1) return null;

  const inside = text.slice(open + 1, close);
  let depth = 0;
  let colon = -1;
  for (let i = 0; i < inside.length; i += 1) {
    const ch = inside[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === ":" && depth === 0) {
      colon = i;
    }
  }

  if (colon !== -1) {
    const rawWeight = inside.slice(colon + 1).trim();
    if (WEIGHT_NUMBER.test(rawWeight)) {
      const content = inside.slice(0, colon).trim();
      if (content.length > 0) {
        return {
          open,
          close,
          content,
          weight: Number.parseFloat(rawWeight),
          explicit: true,
        };
      }
    }
  }

  return {
    open,
    close,
    content: inside.trim(),
    weight: DEFAULT_PAREN_WEIGHT,
    explicit: false,
  };
}

function findEnclosingGroup(
  value: string,
  coreStart: number,
  coreEnd: number
): WeightedGroup | null {
  let depth = 0;
  for (let i = coreStart - 1; i >= 0; i -= 1) {
    const ch = value[i];
    if (ch === ")") {
      depth += 1;
    } else if (ch === "(") {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      const group = parseGroupAt(value, i);
      if (!group) continue;
      // group.close is inclusive while coreEnd is exclusive, so a selection
      // ending exactly on the closing paren still belongs to this group.
      if (group.close < coreEnd - 1) continue;
      if (group.explicit) return group;
      // Unweighted parentheses only apply when the whole group content is
      // selected; a partial word inside `(a b)` should wrap just that word.
      if (
        group.content.length > 0 &&
        value.slice(coreStart, coreEnd).trim() === group.content
      ) {
        return group;
      }
      return null;
    }
  }
  return null;
}

function stepWeight(weight: number, delta: number): number {
  const stepped = Math.round((weight + delta) * 100) / 100;
  if (weight < 0) return Math.min(0, stepped);
  if (weight === 0) return Math.max(0, stepped);
  if (weight < MIN_PROMPT_WEIGHT) {
    return delta < 0
      ? Math.max(0, stepped)
      : Math.max(MIN_PROMPT_WEIGHT, stepped);
  }
  return Math.max(MIN_PROMPT_WEIGHT, stepped);
}

function formatWeight(weight: number): string {
  return String(Math.round(weight * 100) / 100);
}

function replaceGroup(
  value: string,
  group: WeightedGroup,
  nextWeight: number
): PromptWeightEdit {
  const replacement =
    nextWeight === 1
      ? group.content
      : `(${group.content}:${formatWeight(nextWeight)})`;
  return {
    value: value.slice(0, group.open) + replacement + value.slice(group.close + 1),
    selStart: group.open,
    selEnd: group.open + replacement.length,
  };
}

/**
 * Adjusts the prompt weight of the selected text by `delta`.
 * - Plain text becomes `(text:1.05)` / `(text:0.95)`.
 * - Existing `(text:weight)` groups are stepped up/down in place.
 * - A selection inside an explicit weighted group adjusts that group, unless
 *   a nearer unweighted parenthesis only partially contains the selection.
 * - A weight of 1 removes the wrapper again.
 * Returns null when there is no non-whitespace selection to adjust.
 */
export function adjustPromptWeight(
  value: string,
  selStart: number,
  selEnd: number,
  delta: number
): PromptWeightEdit | null {
  const start = Math.max(0, Math.min(selStart, selEnd, value.length));
  const end = Math.max(0, Math.min(Math.max(selStart, selEnd), value.length));
  if (start === end) return null;

  const raw = value.slice(start, end);
  const coreStart = start + (raw.length - raw.trimStart().length);
  const coreEnd = end - (raw.length - raw.trimEnd().length);
  if (coreStart >= coreEnd) return null;

  if (value[coreStart] === "(") {
    const group = parseGroupAt(value, coreStart);
    if (
      group &&
      group.close === coreEnd - 1 &&
      group.content.length > 0
    ) {
      const nextWeight = stepWeight(group.weight, delta);
      return replaceGroup(value, group, nextWeight);
    }
  }

  const enclosing = findEnclosingGroup(value, coreStart, coreEnd);
  if (enclosing) {
    return replaceGroup(value, enclosing, stepWeight(enclosing.weight, delta));
  }

  const content = value.slice(coreStart, coreEnd);
  const nextWeight = stepWeight(1, delta);
  const replacement = `(${content}:${formatWeight(nextWeight)})`;
  return {
    value: value.slice(0, coreStart) + replacement + value.slice(coreEnd),
    selStart: coreStart,
    selEnd: coreStart + replacement.length,
  };
}
