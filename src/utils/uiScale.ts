export const UI_SCALE_OPTIONS = [0.9, 1, 1.15, 1.3] as const;
export const normalizeUiScale = (v?: number | null) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1.6, Math.max(0.8, v)) : 1);
export const applyUiScale = (v?: number | null) => document.documentElement.style.setProperty("--ui-scale", String(normalizeUiScale(v)));
