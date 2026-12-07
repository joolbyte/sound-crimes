export interface Settings {
  speed: number;
  pitch: number;
  reverb: number;
}

export const DEFAULTS: Readonly<Settings> = { speed: 1, pitch: 0, reverb: 0 };

export const RANGES = {
  speed: { min: 0.5, max: 1.5, step: 0.01 },
  pitch: { min: -12, max: 12, step: 0.1 },
  reverb: { min: 0, max: 100, step: 1 },
} as const;

export function normalizeSettings(value: Partial<Settings> = {}): Settings {
  function normalize(key: keyof Settings) {
    const proposed = value[key];
    if (typeof proposed !== "number" || !Number.isFinite(proposed)) return DEFAULTS[key];
    const { min, max, step } = RANGES[key];
    return Number((Math.round(Math.min(max, Math.max(min, proposed)) / step) * step).toFixed(2));
  }
  return { speed: normalize("speed"), pitch: normalize("pitch"), reverb: normalize("reverb") };
}
