import { DEFAULTS, normalizeSettings } from "../shared/settings";
import type { Settings } from "../shared/settings";

export interface Preset { id: string; name: string; settings: Settings }
const STORAGE_KEY = "customPresets";

export const FACTORY_PRESETS: readonly Preset[] = [
  { id: "innocent", name: "Innocent Citizen", settings: { ...DEFAULTS } },
  { id: "cathedral", name: "Lana in a Cathedral", settings: { speed: 0.9, pitch: -2, reverb: 65 } },
  { id: "damage", name: "Emotional Damage", settings: { speed: 0.85, pitch: -3, reverb: 45 } },
  { id: "night", name: "Night Drive Incident", settings: { speed: 0.92, pitch: -4, reverb: 30 } },
  { id: "microwave", name: "Microwave Mode", settings: { speed: 1.25, pitch: 3, reverb: 10 } },
  { id: "crimes", name: "Crimes Against Music", settings: { speed: 0.65, pitch: -7, reverb: 85 } },
];

export async function customPresets(): Promise<Preset[]> {
  const stored = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as Preset[] | undefined;
  if (!Array.isArray(stored)) return [];
  return stored
    .filter(preset => typeof preset?.id === "string" && typeof preset.name === "string")
    .map(preset => ({ ...preset, settings: normalizeSettings(preset.settings) }));
}

export async function savePreset(name: string, settings: Settings) {
  const existing = await customPresets();
  const index = existing.findIndex(item => item.name.toLowerCase() === name.toLowerCase());
  const preset = { id: existing[index]?.id ?? crypto.randomUUID(), name, settings: { ...settings } };
  if (index >= 0) existing[index] = preset;
  else existing.push(preset);
  await chrome.storage.local.set({ [STORAGE_KEY]: existing });
  return { presets: existing, id: preset.id, replaced: index >= 0 };
}
