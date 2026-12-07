import type { Settings } from "./settings";

export type MediaState = "ready" | "waiting" | "limited" | "protected" | "unavailable";

export interface TabState {
  active: boolean;
  settings: Settings;
  media: MediaState;
  error?: string;
}

export type PopupRequest =
  | { to: "background"; type: "state" | "enable" | "disable"; tabId: number }
  | { to: "background"; type: "settings"; tabId: number; settings: Settings };

export type OffscreenRequest =
  | { to: "offscreen"; type: "prepare" | "list" }
  | { to: "offscreen"; type: "start"; tabId: number; streamId: string; settings: Settings }
  | { to: "offscreen"; type: "settings"; tabId: number; settings: Settings }
  | { to: "offscreen"; type: "stop"; tabId: number };

export type BackgroundEvent =
  | { to: "background"; type: "media"; media: MediaState }
  | { to: "background"; type: "capture-ended"; tabId: number; error: string };

export type MediaRequest =
  | { to: "media"; type: "probe" | "stop" }
  | { to: "media"; type: "speed"; speed: number };

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export type VisualMode = "spectrum" | "waveform";
export type VisualFrame = { type: "frame"; samples: number[]; mode: VisualMode };

export async function unwrap<T>(promise: Promise<unknown>): Promise<T> {
  const reply = await promise as Result<T> | undefined;
  if (!reply?.ok) throw new Error(reply?.error ?? "Sound Crimes could not reach its audio engine.");
  return reply.value;
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}
