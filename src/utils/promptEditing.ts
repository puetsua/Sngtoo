export interface EditResult {
  value: string;
  selStart: number;
  selEnd: number;
}

/** Return the [start, end) range covering all lines touched by [selStart, selEnd]. */
function lineBlockRange(value: string, selStart: number, selEnd: number) {
  const start = selStart === 0 ? 0 : value.lastIndexOf("\n", selStart - 1) + 1;
  const endLook = selEnd > selStart && value[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
  const nl = value.indexOf("\n", endLook);
  const end = nl === -1 ? value.length : nl;
  return { start, end, nl };
}

/** Range of the current line including its separating newline so cut/copy round-trips cleanly. */
function singleLineCutRange(value: string, cursor: number): { start: number; end: number } | null {
  if (!value.length) return null;
  const lineStart = cursor === 0 ? 0 : value.lastIndexOf("\n", cursor - 1) + 1;
  const nl = value.indexOf("\n", cursor);
  return {
    start: nl !== -1 ? lineStart : lineStart > 0 ? lineStart - 1 : 0,
    end: nl !== -1 ? nl + 1 : value.length,
  };
}

/** VS Code-style Ctrl+X with no selection: cut the current line. */
export function cutCurrentLine(value: string, cursor: number): { text: string; value: string; cursor: number } | null {
  const range = singleLineCutRange(value, cursor);
  if (!range) return null;
  return {
    text: value.slice(range.start, range.end),
    value: value.slice(0, range.start) + value.slice(range.end),
    cursor: range.start,
  };
}

/** VS Code-style Ctrl+C with no selection: return the current line text to copy. */
export function getCurrentLineText(value: string, cursor: number): string | null {
  const range = singleLineCutRange(value, cursor);
  return range ? value.slice(range.start, range.end) : null;
}

/** VS Code-style Ctrl+Shift+K: delete all lines touched by the selection without using the clipboard. */
export function deleteSelectedLines(value: string, selStart: number, selEnd: number): EditResult | null {
  if (!value.length) return null;
  const { start, end, nl } = lineBlockRange(value, selStart, selEnd);
  const delStart = nl !== -1 ? start : start > 0 ? start - 1 : 0;
  const delEnd = nl !== -1 ? nl + 1 : end;
  return {
    value: value.slice(0, delStart) + value.slice(delEnd),
    selStart: delStart,
    selEnd: delStart,
  };
}

/** VS Code-style Alt+ArrowUp / Alt+ArrowDown: move selected lines up or down by one line. */
export function moveSelectedLines(value: string, selStart: number, selEnd: number, dir: -1 | 1): EditResult | null {
  const { start, end } = lineBlockRange(value, selStart, selEnd);
  const block = value.slice(start, end);
  if (dir === -1) {
    if (start === 0) return null;
    const prevStart = value.lastIndexOf("\n", start - 2) + 1;
    const prevLine = value.slice(prevStart, start - 1);
    const nextValue = value.slice(0, prevStart) + block + "\n" + prevLine + value.slice(end);
    const delta = -(prevLine.length + 1);
    return { value: nextValue, selStart: selStart + delta, selEnd: selEnd + delta };
  }
  if (end === value.length) return null;
  const nextNl = value.indexOf("\n", end + 1);
  const nextEnd = nextNl === -1 ? value.length : nextNl;
  const nextLine = value.slice(end + 1, nextEnd);
  const nextValue = value.slice(0, start) + nextLine + "\n" + block + value.slice(nextEnd);
  const delta = nextLine.length + 1;
  return {
    value: nextValue,
    selStart: Math.min(selStart + delta, nextValue.length),
    selEnd: Math.min(selEnd + delta, nextValue.length),
  };
}

/** VS Code-style Shift+Alt+ArrowUp / Shift+Alt+ArrowDown: duplicate selected lines above or below. */
export function duplicateSelectedLines(value: string, selStart: number, selEnd: number, dir: -1 | 1): EditResult {
  const { start, end } = lineBlockRange(value, selStart, selEnd);
  const block = value.slice(start, end);
  const nextValue = value.slice(0, start) + block + "\n" + block + value.slice(end);
  const shift = dir === 1 ? block.length + 1 : 0;
  return { value: nextValue, selStart: selStart + shift, selEnd: selEnd + shift };
}

/** VS Code-style Ctrl+L: select the current line, or extend to the next line if already at a line boundary. */
export function selectCurrentLine(value: string, selStart: number, selEnd: number): { selStart: number; selEnd: number } | null {
  if (!value.length) return null;
  const start = selStart === 0 ? 0 : value.lastIndexOf("\n", selStart - 1) + 1;
  const nl = value.indexOf("\n", selEnd);
  const end = nl === -1 ? value.length : nl + 1;
  return { selStart: start, selEnd: end };
}

/** VS Code-style Ctrl+Shift+Enter: insert a blank line above the current line. */
export function insertLineAbove(value: string, cursor: number): EditResult {
  const start = cursor === 0 ? 0 : value.lastIndexOf("\n", cursor - 1) + 1;
  return {
    value: value.slice(0, start) + "\n" + value.slice(start),
    selStart: start,
    selEnd: start,
  };
}
