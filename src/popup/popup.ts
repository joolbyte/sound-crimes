import "./popup.css";
import { DEFAULTS, normalizeSettings } from "../shared/settings";
import type { Settings } from "../shared/settings";
import { errorMessage, unwrap } from "../shared/messages";
import type { PopupRequest, TabState } from "../shared/messages";
import { customPresets, FACTORY_PRESETS, savePreset } from "./presets";
import type { Preset } from "./presets";
import { Visualizer } from "./visualizer";

function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

const power = byId<HTMLButtonElement>("power");
const reset = byId<HTMLButtonElement>("reset");
const select = byId<HTMLSelectElement>("presets");
const form = byId<HTMLFormElement>("save-preset");
const nameField = form.elements.namedItem("name") as HTMLInputElement;
const status = byId("status");
const presetStatus = byId("preset-status");
const bundle = chrome.runtime.getManifest();
const visualizer = new Visualizer(byId("visual"), byId("mode"));
const sliders = { speed: byId<HTMLInputElement>("speed"), pitch: byId<HTMLInputElement>("pitch"), reverb: byId<HTMLInputElement>("reverb") };

let tabId: number | undefined;
let tabState: TabState = { active: false, media: "waiting", settings: { ...DEFAULTS } };
let settings: Settings = { ...DEFAULTS };
let presets: Preset[] = [];
let pending: Settings | undefined;
let upload: Promise<void> | undefined;
let inputTimer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

byId("version").textContent = "v" + bundle.version;
if (bundle.homepage_url) {
  const repo = document.createElement("a");
  repo.textContent = "GitHub";
  repo.href = bundle.homepage_url;
  repo.target = "_blank";
  repo.rel = "noopener noreferrer";
  byId("version").after(repo);
}

function request(type: PopupRequest["type"], settingsToSave: Settings = settings) {
  const message: PopupRequest = type === "settings"
    ? { to: "background", type, tabId: tabId!, settings: settingsToSave }
    : { to: "background", type, tabId: tabId! };
  return unwrap<TabState>(chrome.runtime.sendMessage(message));
}

function showError(error: unknown) {
  status.textContent = errorMessage(error, "Sound Crimes could not reach this tab.");
  status.classList.add("error");
}

function showState() {
  const selected = tabId !== undefined;
  status.classList.toggle("error", Boolean(tabState.error));
  power.disabled = !selected || busy;
  power.setAttribute("aria-pressed", String(tabState.active));
  power.textContent = tabState.active ? "STOP THE CRIME" : "COMMIT CRIME";
  if (!busy) {
    const states = {
      ready: "CRIME IN PROGRESS",
      waiting: "CRIME IN PROGRESS · No HTML5 player yet.",
      limited: "CRIME IN PROGRESS · This player can’t change speed.",
      unavailable: "CRIME IN PROGRESS · Speed control unavailable.",
      protected: "Protected media detected.",
    };
    status.textContent = tabState.error ?? (tabState.active ? states[tabState.media] :
      selected ? "Status: suspiciously innocent." : "Chrome hasn’t supplied a tab.");
  }
  power.closest(".power")?.classList.toggle("on", tabState.active);
  visualizer.bind(tabState.active ? tabId : undefined);
}

function showSettings() {
  const { speed, pitch, reverb } = settings;
  const values = {
    speed: speed.toFixed(2) + "×",
    pitch: (pitch > 0 ? "+" : "") + pitch.toFixed(1) + " st",
    reverb: reverb + "%",
  };
  for (const key of Object.keys(sliders) as (keyof Settings)[]) {
    sliders[key].value = String(settings[key]);
    sliders[key].setAttribute("aria-valuetext", values[key]);
    byId<HTMLOutputElement>(key + "-value").value = values[key];
  }
}

function flush() {
  clearTimeout(inputTimer);
  inputTimer = undefined;
  if (upload || !pending) return upload;
  upload = (async () => {
    while (pending) {
      const next = pending;
      pending = undefined;
      try {
        tabState = await request("settings", next);
        showState();
      } catch (error) { showError(error); }
    }
  })().finally(() => { upload = undefined; });
  return upload;
}

function changeSettings(next: Settings, immediate = false) {
  settings = normalizeSettings(next);
  pending = settings;
  showSettings();
  if (immediate) void flush();
  else inputTimer ??= setTimeout(() => void flush(), 40);
}

function showPresets(custom: Preset[], selected = "") {
  presets = [...FACTORY_PRESETS, ...custom];
  const choices = [new Option("Choose a preset…", "")];
  const groups = [document.createElement("optgroup"), document.createElement("optgroup")];
  groups[0]!.label = "Factory presets";
  groups[1]!.label = "Your presets";
  for (const [index, entries] of [FACTORY_PRESETS, custom].entries()) {
    for (const preset of entries) groups[index]!.append(new Option(preset.name, preset.id));
  }
  select.replaceChildren(...choices, groups[0]!, ...(custom.length ? [groups[1]!] : []));
  select.value = selected;
}

for (const [key, slider] of Object.entries(sliders) as [keyof Settings, HTMLInputElement][]) {
  slider.addEventListener("input", () => {
    select.value = "";
    changeSettings({ ...settings, [key]: slider.valueAsNumber });
  });
  slider.addEventListener("change", () => void flush());
}

reset.addEventListener("click", () => {
  select.value = "";
  changeSettings({ ...DEFAULTS }, true);
});
select.addEventListener("change", () => {
  const preset = presets.find(item => item.id === select.value);
  if (preset) changeSettings(preset.settings, true);
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  const name = nameField.value.trim();
  if (!name) return;
  const save = byId<HTMLButtonElement>("save");
  save.disabled = true;
  presetStatus.hidden = false;
  try {
    const result = await savePreset(name, settings);
    showPresets(result.presets, result.id);
    presetStatus.textContent = result.replaced ? "Preset updated." : "Preset saved.";
    nameField.value = "";
  } catch (error) {
    presetStatus.textContent = errorMessage(error, "The preset could not be saved.");
  } finally {
    save.disabled = false;
  }
});

power.addEventListener("click", async () => {
  busy = true;
  power.disabled = true;
  status.classList.remove("error");
  status.textContent = tabState.active ? "Restoring tab audio…" : "Starting the audio engine…";
  try {
    await flush();
    tabState = await request(tabState.active ? "disable" : "enable");
    busy = false;
    showState();
  } catch (error) {
    busy = false;
    showState();
    showError(error);
  }
});

chrome.storage.session.onChanged.addListener(changes => {
  if (tabId === undefined || busy) return;
  const change = changes["tab:" + tabId];
  if (!change?.newValue) return;
  tabState = change.newValue as TabState;
  if (!pending && !upload) {
    settings = tabState.settings;
    showSettings();
  }
  showState();
});

window.addEventListener("pagehide", () => {
  if (pending) void request("settings", pending).catch(() => {});
  pending = undefined;
  visualizer.stop();
}, { once: true });
void (async () => {
  try {
    const [tabs, custom] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      customPresets(),
    ]);
    const tab = tabs[0];
    tabId = tab?.id;
    const title = tab?.title || "Current tab";
    byId("tab-title").textContent = title;
    byId("tab-line").title = title;
    showPresets(custom);
    if (tabId !== undefined) {
      tabState = await request("state");
      settings = tabState.settings;
      for (const control of [...Object.values(sliders), reset, select, nameField, byId<HTMLButtonElement>("save")]) {
        control.disabled = false;
      }
    }
    showSettings();
    showState();
  } catch (error) { showError(error); }
})();
