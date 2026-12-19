/**
 * Strips prompt comments before sending to the engine or saving into image
 * metadata. Matches `strip_prompt_comments` in `src-tauri/src/pipeline.rs`.
 *
 * Supported syntax:
 * - `/* ... *\/` inline or multi-line block comments (unclosed strips to EOF)
 * - `// ...` line comments (preserves `://` such as URLs)
 * - `# ...` full-line comments (leading optional whitespace)
 */
export function stripPromptComments(raw: string): string {
  // Single pass so comment openers inside // or # comments are ignored.
  const lines: string[] = [];
  let current = "";
  let inBlock = false;
  let i = 0;
  const flushLine = () => {
    const cleaned = current.trim();
    if (cleaned.length > 0) lines.push(cleaned);
    current = "";
  };
  while (i < raw.length) {
    if (inBlock) {
      if (raw[i] === "*" && raw[i + 1] === "/") {
        inBlock = false;
        i += 2;
        continue;
      }
      if (raw[i] === "\n") flushLine();
      i += 1;
      continue;
    }
    if (raw[i] === "\r" && raw[i + 1] === "\n") {
      flushLine();
      i += 2;
      continue;
    }
    if (raw[i] === "\n") {
      flushLine();
      i += 1;
      continue;
    }
    if (raw[i] === "#" && current.trim().length === 0) {
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (raw[i] === "/" && raw[i + 1] === "/") {
      const isUrl = i > 0 && raw[i - 1] === ":";
      if (!isUrl) {
        while (i < raw.length && raw[i] !== "\n") i += 1;
        continue;
      }
    }
    if (raw[i] === "/" && raw[i + 1] === "*") {
      inBlock = true;
      i += 2;
      continue;
    }
    if (raw[i] !== "\r") current += raw[i];
    i += 1;
  }
  flushLine();

  // Collapse accidental duplicate commas left by inline /* ... */ removals.
  const joined = lines.join("\n");
  let out = "";
  let prevComma = false;
  for (const ch of joined) {
    if (ch === ",") {
      if (prevComma) continue;
      prevComma = true;
      out += ",";
    } else if (ch === " " || ch === "\t") {
      out += ch;
    } else {
      prevComma = false;
      out += ch;
    }
  }
  return out.trim();
}

/**
 * Toggles line comments on the current line or selected lines inside a
 * textarea (used for Ctrl+/ shortcut). Both `//` and full-line `#`
 * comments (see stripPromptComments) count as commented, so toggling a
 * `# ...` line uncomments it instead of producing `// # ...`.
 */
export function toggleLineComments(
  value: string,
  selStart: number,
  selEnd: number
): { value: string; selStart: number; selEnd: number } {
  const lineStart =
    selStart === 0 ? 0 : value.lastIndexOf("\n", selStart - 1) + 1;
  const endLookup =
    selEnd > selStart && value[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
  const nextNl = value.indexOf("\n", endLookup);
  const lineEnd = nextNl === -1 ? value.length : nextNl;

  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const isCommented = (l: string): boolean => {
    const t = l.trimStart();
    return t.startsWith("//") || t.startsWith("#");
  };
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const allCommented = nonEmpty.length > 0 && nonEmpty.every(isCommented);

  const updated = lines.map((line) => {
    if (line.trim().length === 0) return line;
    if (allCommented) {
      return line.replace(/^(\s*)(?:\/\/|#)\s?/, "$1");
    }
    return isCommented(line) ? line : `// ${line}`;
  });

  const replacement = updated.join("\n");
  const nextValue = value.slice(0, lineStart) + replacement + value.slice(lineEnd);
  const deltaFirst = updated[0].length - lines[0].length;
  const deltaTotal = replacement.length - block.length;
  const nextStart =
    selStart === lineStart ? lineStart : Math.max(lineStart, selStart + deltaFirst);
  const nextEnd = Math.max(nextStart, selEnd + deltaTotal);

  return { value: nextValue, selStart: nextStart, selEnd: nextEnd };
}
