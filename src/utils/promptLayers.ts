import type { PromptLayer, PromptLayerJoiner } from "../types";
import { stripPromptComments } from "./promptComments";

let layerSeq = 1;

export function newPromptLayerId(): string {
  return `layer-${Date.now().toString(36)}-${layerSeq++}`;
}

export function createPromptLayer(
  name: string,
  content = "",
  patch: Partial<PromptLayer> = {}
): PromptLayer {
  return {
    id: newPromptLayerId(),
    name,
    content,
    enabled: true,
    collapsed: true,
    ...patch,
  };
}

export function normalizeJoiner(value: unknown): PromptLayerJoiner {
  return value === "newline" ? "newline" : "comma";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function clonePromptLayers(layers: PromptLayer[]): PromptLayer[] {
  return layers.map((l) => ({ ...l }));
}

/**
 * Accepts layer arrays coming from `.sngtoo`, presets, PNG metadata or
 * persisted session drafts. Invalid/missing data falls back to a single layer
 * built from the legacy prompt string.
 */
export function normalizePromptLayers(
  raw: unknown,
  fallbackText: string,
  fallbackName: string,
  unnamedLayerName: (n: number) => string = (n) => `圖層 ${n}`
): PromptLayer[] {
  if (Array.isArray(raw)) {
    const seen = new Set<string>();
    const out: PromptLayer[] = [];
    for (const item of raw) {
      if (!isRecord(item)) continue;
      let id =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : newPromptLayerId();
      while (seen.has(id)) id = newPromptLayerId();
      seen.add(id);
      const textareaHeight =
        typeof item.textareaHeight === "number" &&
        Number.isFinite(item.textareaHeight) &&
        item.textareaHeight >= 40
          ? Math.round(item.textareaHeight)
          : undefined;
      out.push({
        id,
        name:
          typeof item.name === "string" && item.name.trim()
            ? item.name
            : unnamedLayerName(out.length + 1),
        content: typeof item.content === "string" ? item.content : "",
        enabled: item.enabled !== false,
        collapsed: item.collapsed !== false,
        ...(textareaHeight !== undefined ? { textareaHeight } : {}),
      });
    }
    if (out.length > 0) return out;
  }
  return layersFromPromptText(fallbackText, fallbackName, unnamedLayerName);
}

/**
 * Restores layers from a plain prompt string. Lines starting with `###`
 * (optionally followed by a layer name) start a new layer; text without any
 * separator becomes a single layer.
 */
export function layersFromPromptText(
  text: string,
  fallbackName = "提示詞",
  unnamedLayerName: (n: number) => string = (n) => `圖層 ${n}`
): PromptLayer[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return [createPromptLayer(fallbackName, "")];
  }
  const groups: { name: string; lines: string[] }[] = [];
  let current: { name: string; lines: string[] } = {
    name: fallbackName,
    lines: [],
  };
  let sawHeading = false;
  for (const line of normalized.split("\n")) {
    const m = /^\s*###(?!#)\s*(.*)$/.exec(line);
    if (m) {
      if (sawHeading || current.lines.some((l) => l.trim())) {
        groups.push(current);
      }
      const label = m[1].trim();
      current = {
        name: label || unnamedLayerName(groups.length + 1),
        lines: [],
      };
      sawHeading = true;
    } else {
      current.lines.push(line);
    }
  }
  if (sawHeading || current.lines.some((l) => l.trim())) {
    groups.push(current);
  }
  if (groups.length === 0) {
    return [createPromptLayer(fallbackName, normalized.trim())];
  }
  return groups.map((g, i) =>
    createPromptLayer(g.name || unnamedLayerName(i + 1), g.lines.join("\n").trim())
  );
}

function trimLayerText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .replace(/^,+|,+$/g, "")
    .trim();
}

/**
 * Merges enabled layers in order. When `strip` is true each layer is passed
 * through `stripPromptComments` before joining, matching what the engine
 * receives (and what is written to PNG metadata).
 */
export function mergePromptLayers(
  layers: PromptLayer[],
  joiner: PromptLayerJoiner,
  strip = true
): string {
  const parts = layers
    .filter((l) => l.enabled)
    .map((l) => trimLayerText(strip ? stripPromptComments(l.content) : l.content))
    .filter(Boolean);
  if (parts.length === 0) return "";
  if (joiner === "newline") return parts.join("\n");
  return parts
    .map((p) =>
      p
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(", ")
    )
    .filter(Boolean)
    .join(", ")
    .replace(/,\s*,+/g, ",");
}

/**
 * Merges explicitly referenced layers in layer-list order. Unlike the main
 * prompt merge, referenced layers are included even when their main-prompt
 * toggle is off.
 */
export function mergeReferencedLayers(
  layers: PromptLayer[],
  ids: string[] | undefined,
  joiner: PromptLayerJoiner,
  strip = true
): string {
  if (!ids || ids.length === 0) return "";
  const wanted = new Set(ids);
  const parts = layers
    .filter((l) => wanted.has(l.id))
    .map((l) => trimLayerText(strip ? stripPromptComments(l.content) : l.content))
    .filter(Boolean);
  if (parts.length === 0) return "";
  if (joiner === "newline") return parts.join("\n");
  return parts
    .map((p) =>
      p
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(", ")
    )
    .filter(Boolean)
    .join(", ")
    .replace(/,\s*,+/g, ",");
}

/** Combined detailer prompt from referenced layers followed by custom text. */
export function resolveDetailerPrompt(
  customText: string,
  layerIds: string[] | undefined,
  layers: PromptLayer[],
  joiner: PromptLayerJoiner
): string {
  const fromLayers = mergeReferencedLayers(layers, layerIds, joiner, true);
  const custom = customText.trim();
  if (!fromLayers) return custom;
  if (!custom) return fromLayers;
  if (joiner === "newline") return `${fromLayers}\n${custom}`;
  return `${fromLayers}, ${custom}`.replace(/,\s*,+/g, ",");
}

/** Short single-line preview of a layer's content for the layer list. */
export function layerSummary(layer: PromptLayer): string {
  const cleaned = stripPromptComments(layer.content);
  const flat = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(", ");
  return flat || layer.content.replace(/\s+/g, " ").trim();
}
