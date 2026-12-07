import { DEFAULTS, normalizeSettings } from "../shared/settings";
import { errorMessage, unwrap } from "../shared/messages";
import type { BackgroundEvent, MediaRequest, MediaState, PopupRequest, Result, TabState } from "../shared/messages";
import { audio, closeIfUnused, ensureOffscreen, hasOffscreen, OFFSCREEN_URL, withOffscreenLifecycle } from "./offscreen-client";

interface Session extends TabState { origin?: string }
const queues = new Map<number, Promise<unknown>>();
const popupUrl = chrome.runtime.getURL("popup.html").split("?")[0];
const key = (tabId: number) => "tab:" + tabId;

function inTab<T>(tabId: number, operation: () => Promise<T>) {
  const run = (queues.get(tabId) ?? Promise.resolve()).catch(() => {}).then(operation);
  queues.set(tabId, run);
  const release = () => { if (queues.get(tabId) === run) queues.delete(tabId); };
  void run.then(release, release);
  return run;
}

async function state(tabId: number): Promise<Session> {
  const id = key(tabId);
  const stored = (await chrome.storage.session.get(id))[id] as Session | undefined;
  return stored ?? { active: false, media: "waiting", settings: { ...DEFAULTS } };
}

async function save(tabId: number, result: Session) {
  await chrome.storage.session.set({ [key(tabId)]: result });
  return result;
}

function tellMedia(tabId: number, message: MediaRequest) {
  return unwrap<MediaState>(chrome.tabs.sendMessage(tabId, message, { frameId: 0 }));
}

function loadController(tabId: number) {
  return chrome.scripting.executeScript({ target: { tabId }, files: ["media.js"] });
}

function origin(url?: string) {
  if (!url) return;
  const parsed = new URL(url);
  if (["http:", "https:", "file:"].includes(parsed.protocol)) return parsed.origin;
}

async function releaseCapture(tabId: number) {
  return withOffscreenLifecycle(async () => {
    if (await hasOffscreen()) {
      await audio({ to: "offscreen", type: "stop", tabId });
      await closeIfUnused();
    }
  });
}

async function disable(tabId: number, session: Session, error?: string) {
  await tellMedia(tabId, { to: "media", type: "stop" }).catch(() => {});
  let failure = error;
  try {
    await releaseCapture(tabId);
  } catch {
    failure ??= "Chrome did not confirm audio cleanup. Reload the tab if its audio does not return.";
  }
  return save(tabId, { active: false, settings: session.settings, media: "waiting", error: failure });
}

async function enable(tabId: number, session: Session) {
  if (session.active) {
    const ids = await hasOffscreen()
      ? await audio<number[]>({ to: "offscreen", type: "list" }).catch(() => [])
      : [];
    if (ids.includes(tabId)) return session;
    session = await disable(tabId, session);
  }
  try {
    const tab = await chrome.tabs.get(tabId);
    const site = origin(tab.url);
    if (!site) throw new Error("Open a website with playable audio or video. Chrome system pages are restricted.");
    try {
      await loadController(tabId);
    } catch {
      throw new Error("Chrome does not allow Sound Crimes to access this page.");
    }
    const media = await tellMedia(tabId, { to: "media", type: "probe" });
    if (media === "protected") throw new Error("Protected media detected. Sound Crimes left this tab’s audio with Chrome.");

    await withOffscreenLifecycle(async () => {
      await ensureOffscreen();
      await audio({ to: "offscreen", type: "prepare" });
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
      await audio({ to: "offscreen", type: "start", tabId, streamId, settings: session.settings });
    });

    if (origin((await chrome.tabs.get(tabId)).url) !== site) {
      throw new Error("The tab changed sites. Enable Sound Crimes again on the new page.");
    }
    const result = await tellMedia(tabId, { to: "media", type: "speed", speed: session.settings.speed })
      .catch((): MediaState => "unavailable");
    if (result === "protected") throw new Error("Protected media detected. Chrome restored the tab’s original audio.");
    return save(tabId, { ...session, active: true, origin: site, media: result, error: undefined });
  } catch (error) {
    return disable(tabId, session, errorMessage(error, "Chrome could not capture this tab’s audio."));
  }
}

async function handle(message: PopupRequest) {
  const { tabId } = message;
  let session = await state(tabId);
  switch (message.type) {
    case "state":
      if (session.active) {
        const ids = await hasOffscreen()
          ? await audio<number[]>({ to: "offscreen", type: "list" }).catch(() => [])
          : [];
        if (!ids.includes(tabId)) return disable(tabId, session, "Chrome stopped audio capture for this tab.");
      }
      return session;
    case "enable": return enable(tabId, session);
    case "disable": return disable(tabId, session);
    case "settings": {
      const previous = session.settings;
      session = await save(tabId, { ...session, settings: normalizeSettings(message.settings) });
      if (!session.active) return session;
      try {
        const { settings } = session;
        if (settings.pitch !== previous.pitch || settings.reverb !== previous.reverb) {
          await audio({ to: "offscreen", type: "settings", tabId, settings });
        }
        if (previous.speed !== settings.speed) {
          const media = await tellMedia(tabId, { to: "media", type: "speed", speed: settings.speed })
            .catch((): MediaState => "unavailable");
          if (media === "protected") return disable(tabId, session, "Protected media detected. Chrome restored the tab’s original audio.");
          session = await save(tabId, { ...session, media });
        }
        return session;
      } catch (error) {
        return disable(tabId, session, errorMessage(error, "The audio engine disconnected."));
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message: PopupRequest | BackgroundEvent, sender, respond: (value: Result<unknown>) => void) => {
  if (sender.id !== chrome.runtime.id || message?.to !== "background") return;

  if (message.type === "media") {
    const tabId = sender.tab?.id;
    if (tabId !== undefined && sender.frameId === 0) void inTab(tabId, async () => {
      const session = await state(tabId);
      // Ignore queued events from a previous page. Re-injection will report the
      // current state on navigation completion.
      if (!session.active || origin(sender.url) !== session.origin) return;
      if (message.media === "protected") {
        await disable(tabId, session, "Protected media detected. Chrome restored the tab’s original audio.");
      } else if (message.media !== session.media) {
        await save(tabId, { ...session, media: message.media });
      }
    }).catch(console.error);
    return;
  }
  if (message.type === "capture-ended") {
    if (sender.url === OFFSCREEN_URL) void inTab(message.tabId, async () => {
      const session = await state(message.tabId);
      if (session.active) await disable(message.tabId, session, message.error);
    }).catch(console.error);
    return;
  }
  if (sender.url?.split("?")[0] !== popupUrl || !Number.isInteger(message.tabId)) return;
  void inTab(message.tabId, () => handle(message)).then(
    value => respond({ ok: true, value }),
    error => respond({ ok: false, error: errorMessage(error, "Sound Crimes encountered an extension error.") }),
  );
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!change.url && change.status !== "complete") return;
  void inTab(tabId, async () => {
    const session = await state(tabId);
    if (!session.active) return;
    if (origin(change.url ?? tab.url) !== session.origin) {
      await disable(tabId, session, "The tab changed sites. Enable Sound Crimes again on the new page.");
    } else if (change.status === "complete") {
      const media = await loadController(tabId)
        .then(() => tellMedia(tabId, { to: "media", type: "speed", speed: session.settings.speed }))
        .catch((): MediaState => "unavailable");
      if (media === "protected") {
        await disable(tabId, session, "Protected media detected. Chrome restored the tab’s original audio.");
      } else await save(tabId, { ...session, media });
    }
  }).catch(console.error);
});

function tabGone(tabId: number) {
  void inTab(tabId, async () => {
    try {
      if ((await state(tabId)).active) await releaseCapture(tabId);
    } finally {
      await chrome.storage.session.remove(key(tabId));
    }
  }).catch(console.error);
}

chrome.tabs.onRemoved.addListener(tabGone);
chrome.tabs.onReplaced.addListener((_added, removed) => tabGone(removed));
