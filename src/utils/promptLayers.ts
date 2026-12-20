import type { PromptLayer, PromptLayerJoiner } from "../types";
import { stripPromptComments } from "./promptComments";

let layerSeq = 1;
const nextId = () => `layer-${Date.now().toString(36)}-${layerSeq++}`;

export const createPromptLayer = (name: string, content = "", patch: Partial<PromptLayer> = {}): PromptLayer =>
  ({ id: nextId(), name, content, enabled: true, collapsed: true, ...patch });

export const normalizeJoiner = (v: unknown): PromptLayerJoiner => (v === "newline" ? "newline" : "comma");
export const clonePromptLayers = (layers: PromptLayer[]): PromptLayer[] => layers.map((l) => ({ ...l }));

export function normalizePromptLayers(
  raw: unknown,
  fallbackText: string,
  fallbackName: string,
  unnamed: (n: number) => string = (n) => `圖層 ${n}`,
): PromptLayer[] {
  if (Array.isArray(raw)) {
    const seen = new Set<string>(), out: PromptLayer[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      let id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : nextId();
      while (seen.has(id)) id = nextId();
      seen.add(id);
      const th = typeof r.textareaHeight === "number" && Number.isFinite(r.textareaHeight) && r.textareaHeight >= 40
        ? Math.round(r.textareaHeight) : undefined;
      out.push({
        id,
        name: typeof r.name === "string" && r.name.trim() ? r.name : unnamed(out.length + 1),
        content: typeof r.content === "string" ? r.content : "",
        enabled: r.enabled !== false,
        collapsed: r.collapsed !== false,
        ...(th !== undefined ? { textareaHeight: th } : {}),
      });
    }
    if (out.length) return out;
  }
  const normalized = fallbackText.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [createPromptLayer(fallbackName, "")];
  const groups: { name: string; lines: string[] }[] = [];
  let cur = { name: fallbackName, lines: [] as string[] }, saw = false;
  for (const line of normalized.split("\n")) {
    const m = /^\s*###(?!#)\s*(.*)$/.exec(line);
    if (m) {
      if (saw || cur.lines.some((l) => l.trim())) groups.push(cur);
      cur = { name: m[1].trim() || unnamed(groups.length + 1), lines: [] };
      saw = true;
    } else cur.lines.push(line);
  }
  if (saw || cur.lines.some((l) => l.trim())) groups.push(cur);
  return groups.length
    ? groups.map((g, i) => createPromptLayer(g.name || unnamed(i + 1), g.lines.join("\n").trim()))
    : [createPromptLayer(fallbackName, normalized.trim())];
}

const trimLayer = (text: string) =>
  text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n").replace(/^,+|,+$/g, "").trim();

function joinLayers(layers: PromptLayer[], joiner: PromptLayerJoiner, strip: boolean): string {
  const parts = layers.map((l) => trimLayer(strip ? stripPromptComments(l.content) : l.content)).filter(Boolean);
  if (!parts.length) return "";
  if (joiner === "newline") return parts.join("\n");
  return parts.map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean).join(", ")).filter(Boolean).join(", ").replace(/,\s*,+/g, ",");
}

export const mergePromptLayers = (layers: PromptLayer[], joiner: PromptLayerJoiner, strip = true): string =>
  joinLayers(layers.filter((l) => l.enabled), joiner, strip);

export function resolveDetailerPrompt(customText: string, layerIds: string[] | undefined, layers: PromptLayer[], joiner: PromptLayerJoiner): string {
  const wanted = layerIds?.length ? new Set(layerIds) : null;
  const fromLayers = wanted ? joinLayers(layers.filter((l) => wanted.has(l.id)), joiner, true) : "";
  const custom = customText.trim();
  if (!fromLayers) return custom;
  if (!custom) return fromLayers;
  return joiner === "newline" ? `${fromLayers}\n${custom}` : `${fromLayers}, ${custom}`.replace(/,\s*,+/g, ",");
}

export const layerSummary = (layer: PromptLayer): string =>
  stripPromptComments(layer.content).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(", ") ||
  layer.content.replace(/\s+/g, " ").trim();
