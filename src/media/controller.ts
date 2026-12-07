import type { BackgroundEvent, MediaRequest, MediaState, Result } from "../shared/messages";

type Original = { rate: number; preservesPitch: boolean };
type Player = { cleanup: AbortController; original?: Original; protected: boolean; failed: boolean;
  attempts: number; previous: number; enforce?: ReturnType<typeof setTimeout> };

const KEY = "__soundCrimesMediaController";
const controllerWindow = globalThis as typeof globalThis & { [KEY]?: { dispose(): void } };

if (!controllerWindow[KEY]) {
  const players = new Map<HTMLMediaElement, Player>();
  let desired: number | undefined;
  let outcome: MediaState = "waiting";
  let timer: ReturnType<typeof setInterval> | undefined;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let nextShadowScan = 0;
  let rootEvents = new AbortController();

  // Compare tags: same-origin iframe nodes have a different constructor realm.
  function mediaElement(target: EventTarget | null): target is HTMLMediaElement {
    const tag = (target as Element | null)?.localName;
    return tag === "video" || tag === "audio";
  }

  function inspectRoot(root: Document | ShadowRoot, deep: boolean, result: Set<HTMLMediaElement>) {
    for (const media of root.querySelectorAll<HTMLMediaElement>("audio, video")) result.add(media);
    for (const frame of root.querySelectorAll<HTMLIFrameElement>("iframe")) {
      if (frame.contentDocument) inspectRoot(frame.contentDocument, deep, result);
    }
    if (deep) {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) inspectRoot(element.shadowRoot, true, result);
      }
    }
  }

  function restore(media: HTMLMediaElement, player: Player) {
    clearTimeout(player.enforce);
    if (!player.original) return;
    try {
      media.preservesPitch = player.original.preservesPitch;
      media.playbackRate = player.original.rate;
    } catch {
      // Some live players reject rate writes when the source is replaced.
    }
    player.original = undefined;
  }

  function apply(media: HTMLMediaElement, player: Player) {
    if (desired === undefined || player.protected || player.failed || media.mediaKeys || media.srcObject) return;
    player.original ??= { rate: media.playbackRate, preservesPitch: media.preservesPitch };
    try {
      if (!media.preservesPitch) media.preservesPitch = true;
      if (media.playbackRate !== desired) media.playbackRate = desired;
      if (media.playbackRate !== desired) player.failed = true;
    } catch {
      player.failed = true;
    }
  }

  function track(media: HTMLMediaElement) {
    if (players.has(media)) return;
    const player: Player = { cleanup: new AbortController(), attempts: 0, previous: -Infinity,
      protected: false, failed: false };
    players.set(media, player);
    const { signal } = player.cleanup;
    function refreshSource() {
      player.failed = false;
      player.attempts = 0;
      if (!media.mediaKeys) player.protected = false;
      apply(media, player);
      report();
    }
    media.addEventListener("loadstart", refreshSource, { signal });
    media.addEventListener("loadedmetadata", () => { apply(media, player); report(); }, { signal });
    media.addEventListener("encrypted", () => { player.protected = true; report(); }, { signal });
    media.addEventListener("ratechange", () => {
      if (desired === undefined || player.failed || media.playbackRate === desired || player.enforce) return;
      player.enforce = setTimeout(() => {
        player.enforce = undefined;
        if (desired === undefined || desired === media.playbackRate) return;
        const now = performance.now();
        if (now - player.previous > 1500) player.attempts = 0;
        player.previous = now;
        if (++player.attempts > 3) player.failed = true;
        apply(media, player);
        report();
      }, 125);
    }, { signal });
  }

  function status(): MediaState {
    const attached = [...players].filter(([media]) => media.isConnected);
    if (attached.some(([media, player]) => media.mediaKeys || player.protected)) return "protected";
    if (attached.some(([media, player]) => !player.failed && !media.srcObject &&
      Boolean(media.currentSrc || media.hasAttribute("src") || media.querySelector("source")))) return "ready";
    return attached.length ? "limited" : "waiting";
  }

  function report() {
    const media = status();
    if (media === outcome || desired === undefined) return;
    outcome = media;
    const event: BackgroundEvent = { to: "background", type: "media", media };
    void chrome.runtime.sendMessage(event).catch(() => {});
  }

  function scan(probe = false) {
    const found = new Set<HTMLMediaElement>();
    const now = performance.now();
    const deep = probe || now >= nextShadowScan;
    if (deep) nextShadowScan = now + 5000;
    inspectRoot(document, deep, found);
    for (const [media, player] of players) {
      if (!media.isConnected || !media.ownerDocument.defaultView) {
        restore(media, player);
        player.cleanup.abort();
        players.delete(media);
      }
    }
    for (const media of found) track(media);
    for (const [media, player] of players) apply(media, player);
    return status();
  }

  // Capture play/metadata on the top document so newly mounted YouTube players
  // inherit the rate promptly. The periodic scan covers frames and replacements.
  function rescan() {
    if (!chrome.runtime.id) return controllerWindow[KEY]?.dispose();
    scan();
    report();
  }

  function beginTracking() {
    if (timer) return;
    rootEvents = new AbortController();
    const options = { signal: rootEvents.signal, capture: true };
    for (const type of ["play", "loadedmetadata", "encrypted"]) {
      document.addEventListener(type, event => {
        const target = event.composedPath()[0] ?? event.target;
        if (mediaElement(target)) {
          track(target);
          const player = players.get(target)!;
          if (type === "encrypted") player.protected = true;
          apply(target, player);
          report();
        }
      }, options);
    }
    document.addEventListener("yt-navigate-finish", () => {
      clearTimeout(refresh);
      refresh = setTimeout(rescan, 50);
    }, options);
    timer = setInterval(rescan, 900);
  }

  function stopTracking() {
    desired = undefined;
    outcome = "waiting";
    clearInterval(timer);
    clearTimeout(refresh);
    timer = undefined;
    nextShadowScan = 0;
    rootEvents.abort();
    for (const [media, player] of players) {
      restore(media, player);
      player.cleanup.abort();
    }
    players.clear();
  }

  const listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] =
    (message: MediaRequest, sender, respond: (response: Result<MediaState>) => void) => {
      if (message?.to !== "media" || sender.id !== chrome.runtime.id) return;
      let media: MediaState = "waiting";
      if (message.type === "stop") stopTracking();
      if (message.type === "probe") {
        media = scan(true);
        if (desired === undefined) stopTracking();
      }
      if (message.type === "speed") {
        if (desired !== message.speed) {
          for (const player of players.values()) { player.failed = false; player.attempts = 0; }
        }
        desired = message.speed;
        media = outcome = scan(!timer);
        beginTracking();
      }
      respond({ ok: true, value: media });
    };

  chrome.runtime.onMessage.addListener(listener);
  controllerWindow[KEY] = { dispose() {
    stopTracking();
    if (chrome.runtime.id) chrome.runtime.onMessage.removeListener(listener);
    delete controllerWindow[KEY];
  } };
}
