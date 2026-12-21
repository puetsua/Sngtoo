/** Strips `/* ... *\/`, `// ...` (preserving `://`), and full-line `# ...` comments. */
export function stripPromptComments(raw: string): string {
  const lines: string[] = [];
  let cur = "", inBlock = false, i = 0;
  const flush = () => { const t = cur.trim(); if (t) lines.push(t); cur = ""; };
  while (i < raw.length) {
    const ch = raw[i], next = raw[i + 1];
    if (inBlock) {
      if (ch === "*" && next === "/") { inBlock = false; i += 2; }
      else { if (ch === "\n") flush(); i++; }
    } else if (ch === "\r" && next === "\n") { flush(); i += 2; }
    else if (ch === "\n") { flush(); i++; }
    else if ((ch === "#" && !cur.trim()) || (ch === "/" && next === "/" && raw[i - 1] !== ":")) {
      while (i < raw.length && raw[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") { inBlock = true; i += 2; }
    else { if (ch !== "\r") cur += ch; i++; }
  }
  flush();
  return lines.join("\n").replace(/,(?:[\t ]*,)+/g, ",").trim();
}

export function toggleLineComments(value: string, selStart: number, selEnd: number) {
  const lineStart = selStart === 0 ? 0 : value.lastIndexOf("\n", selStart - 1) + 1;
  const endLook = selEnd > selStart && value[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
  const nl = value.indexOf("\n", endLook);
  const lineEnd = nl === -1 ? value.length : nl;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const isCom = (l: string) => { const t = l.trimStart(); return t.startsWith("//") || t.startsWith("#"); };
  const nonEmpty = lines.filter((l) => l.trim());
  const allCom = nonEmpty.length > 0 && nonEmpty.every(isCom);
  const updated = lines.map((l) => (!l.trim() ? l : allCom ? l.replace(/^(\s*)(?:\/\/|#)\s?/, "$1") : isCom(l) ? l : `// ${l}`));
  const rep = updated.join("\n");
  const nextStart = selStart === lineStart ? lineStart : Math.max(lineStart, selStart + updated[0].length - lines[0].length);
  return { value: value.slice(0, lineStart) + rep + value.slice(lineEnd), selStart: nextStart, selEnd: Math.max(nextStart, selEnd + rep.length - block.length) };
}
