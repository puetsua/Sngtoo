import { api } from "../api";
import type { CivitaiInfo } from "../types";

const cache = new Map<string, CivitaiInfo | null>();
const pending = new Map<string, Promise<CivitaiInfo | null>>();
const queue: (() => void)[] = [];
let active = 0;

export const getCachedCivitai = (path: string, key = path) => cache.get(key);
export const clearCivitaiCache = () => cache.clear();

export function fetchCivitaiInfo(path: string, key = path): Promise<CivitaiInfo | null> {
  if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null);
  const existing = pending.get(key);
  if (existing) return existing;
  const promise = new Promise<CivitaiInfo | null>((resolve) => {
    const run = () => {
      active++;
      api.getLoraCivitaiInfo(path)
        .then((info) => { if (info) cache.set(key, info); resolve(info); })
        .catch(() => resolve(null))
        .finally(() => { pending.delete(key); active--; if (active < 2) queue.shift()?.(); });
    };
    if (active < 2) run(); else queue.push(run);
  });
  pending.set(key, promise);
  return promise;
}

export const civitaiImageUrl = (url: string, width: number) =>
  url.includes("/original=true/") ? url.replace("/original=true/", `/width=${width}/`) : url;
