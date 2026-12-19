import { api } from "../api";
import type { CivitaiInfo } from "../types";

const cache = new Map<string, CivitaiInfo | null>();
const pending = new Map<string, Promise<CivitaiInfo | null>>();
const queue: (() => void)[] = [];
let active = 0;
const MAX_CONCURRENT = 2;

function runNext() {
  if (active >= MAX_CONCURRENT) return;
  const job = queue.shift();
  if (job) job();
}

export function getCachedCivitai(
  path: string,
  cacheKey: string = path,
): CivitaiInfo | null | undefined {
  return cache.get(cacheKey);
}

export function clearCivitaiCache() {
  cache.clear();
}

export function fetchCivitaiInfo(
  path: string,
  cacheKey: string = path,
): Promise<CivitaiInfo | null> {
  if (cache.has(cacheKey)) return Promise.resolve(cache.get(cacheKey) ?? null);
  const existing = pending.get(cacheKey);
  if (existing) return existing;

  let resolveFn: (value: CivitaiInfo | null) => void = () => {};
  const promise = new Promise<CivitaiInfo | null>((resolve) => {
    resolveFn = resolve;
  });
  pending.set(cacheKey, promise);

  const run = () => {
    active++;
    api
      .getLoraCivitaiInfo(path)
      .then((info) => {
        // Null (disabled / not found) is not cached: re-enabling Civitai
        // or replacing the file must be able to refetch.
        if (info) cache.set(cacheKey, info);
        resolveFn(info);
      })
      .catch(() => {
        // Do not cache transient failures so a later attempt can retry.
        resolveFn(null);
      })
      .finally(() => {
        pending.delete(cacheKey);
        active--;
        runNext();
      });
  };

  if (active < MAX_CONCURRENT) run();
  else queue.push(run);
  return promise;
}

export function civitaiImageUrl(url: string, width: number): string {
  if (url.includes("/original=true/")) {
    return url.replace("/original=true/", `/width=${width}/`);
  }
  return url;
}
