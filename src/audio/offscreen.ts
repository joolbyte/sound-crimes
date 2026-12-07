import { AudioGraph, prepareAudio } from "./graph";
import { errorMessage } from "../shared/messages";
import type { BackgroundEvent, OffscreenRequest, Result, VisualMode } from "../shared/messages";
import type { Settings } from "../shared/settings";

type Capture = { stream: MediaStream; graph: AudioGraph };
const captures = new Map<number, Capture>();
const subscribers = new Map<chrome.runtime.Port, { tabId: number; mode: VisualMode }>();
let renderTimer: ReturnType<typeof setInterval> | undefined;
let context: AudioContext | undefined;
let resources: Promise<AudioBuffer> | undefined;

function prepare() {
  if (!context) {
    context = new AudioContext({ latencyHint: "interactive" });
    resources = prepareAudio(context);
  }
  return resources!;
}

async function start(tabId: number, streamId: string, settings: Settings) {
  const impulse = await prepare();
  if (captures.has(tabId)) throw new Error("This tab already has an audio route.");
  // Chromium's tab source constraints are distinct from microphone constraints.
  const audio = { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } };
  const stream = await navigator.mediaDevices.getUserMedia({ audio: audio as MediaTrackConstraints, video: false });
  let graph: AudioGraph | undefined;
  try {
    const current = context!;
    graph = new AudioGraph(current, stream, impulse, () => {
      if (captures.get(tabId)?.graph === graph) {
        void ended(tabId, "An audio processor stopped. Chrome restored the tab’s original sound.");
      }
    });
    captures.set(tabId, { stream, graph });
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => {
        if (captures.get(tabId)?.stream === stream) {
          void ended(tabId, "Chrome stopped audio capture for this tab.");
        }
      }, { once: true });
    }
    await withDeadline(current.resume(), "Chrome suspended audio output. Start playback and try again.");
    await graph.update(settings);
    if (captures.get(tabId)?.stream !== stream) throw new Error("The tab closed or stopped sharing audio.");
  } catch (error) {
    if (graph) deleteCapture(tabId);
    else stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}

async function withDeadline<T>(promise: Promise<T>, message: string) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(message)), 4200); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function deleteCapture(tabId: number) {
  const capture = captures.get(tabId);
  if (!capture) return;
  captures.delete(tabId);
  capture.stream.getTracks().forEach(track => track.stop());
  capture.graph.dispose();
}

async function stop(tabId: number) {
  const capture = captures.get(tabId);
  if (!capture) return;
  capture.graph.fadeOut();
  await new Promise(resolve => setTimeout(resolve, 18));
  if (captures.get(tabId) === capture) deleteCapture(tabId);
}

async function ended(tabId: number, error: string) {
  deleteCapture(tabId);
  const event: BackgroundEvent = { to: "background", type: "capture-ended", tabId, error };
  await chrome.runtime.sendMessage(event).catch(() => {});
}

async function handle(message: OffscreenRequest) {
  switch (message.type) {
    case "prepare": await prepare(); return;
    case "start": return start(message.tabId, message.streamId, message.settings);
    case "stop": return stop(message.tabId);
    case "settings": {
      const capture = captures.get(message.tabId);
      if (!capture) throw new Error("Chrome ended audio capture. Enable Sound Crimes again.");
      return capture.graph.update(message.settings);
    }
    case "list": return [...captures.keys()];
  }
}

chrome.runtime.onMessage.addListener((message: OffscreenRequest, sender, respond: (reply: Result<unknown>) => void) => {
  if (sender.id !== chrome.runtime.id || message?.to !== "offscreen") return;
  void handle(message).then(
    value => respond({ ok: true, value }),
    error => respond({ ok: false, error: errorMessage(error, "Chrome could not capture this tab’s audio.") }),
  );
  return true;
});

function subscribe(port: chrome.runtime.Port) {
  port.onMessage.addListener(message => {
    if (!Number.isInteger(message?.tabId) || !["spectrum", "waveform"].includes(message.mode)) return;
    subscribers.set(port, { tabId: message.tabId, mode: message.mode });
    if (!renderTimer) renderTimer = setInterval(render, 34);
  });
  port.onDisconnect.addListener(() => {
    subscribers.delete(port);
    disconnectUnusedAnalyzers();
    if (!subscribers.size) {
      clearInterval(renderTimer);
      renderTimer = undefined;
    }
  });
}

function disconnectUnusedAnalyzers() {
  const visible = new Set([...subscribers.values()].map(subscription => subscription.tabId));
  for (const [id, capture] of captures) {
    if (!visible.has(id)) capture.graph.stopVisualizing();
  }
}

function render() {
  const frames = new Map<string, number[]>();
  for (const [port, { tabId, mode }] of subscribers) {
    const capture = captures.get(tabId);
    if (!capture) continue;
    const key = tabId + mode;
    const samples = frames.get(key) ?? capture.graph.visualize(mode);
    frames.set(key, samples);
    try { port.postMessage({ type: "frame", mode, samples }); } catch { subscribers.delete(port); }
  }
  disconnectUnusedAnalyzers();
  if (!subscribers.size) {
    clearInterval(renderTimer);
    renderTimer = undefined;
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name === "sound-crimes-visualizer" && port.sender?.id === chrome.runtime.id) subscribe(port);
});
