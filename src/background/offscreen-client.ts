import type { OffscreenRequest } from "../shared/messages";
import { unwrap } from "../shared/messages";

export const OFFSCREEN_URL = chrome.runtime.getURL("offscreen.html");
let lifecycle: Promise<unknown> = Promise.resolve();

export function withOffscreenLifecycle<T>(operation: () => Promise<T>) {
  const run = lifecycle.then(operation);
  lifecycle = run.catch(() => {});
  return run;
}

export async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [OFFSCREEN_URL],
  });
  return contexts.length > 0;
}

export async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: "Play the locally captured tab audio through Sound Crimes while its popup is closed.",
  });
}

export function audio<T = void>(message: OffscreenRequest) {
  return unwrap<T>(chrome.runtime.sendMessage(message));
}

export async function closeIfUnused() {
  if (await hasOffscreen() && (await audio<number[]>({ to: "offscreen", type: "list" })).length === 0) {
    await chrome.offscreen.closeDocument();
  }
}
