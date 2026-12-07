import type { VisualFrame, VisualMode } from "../shared/messages";

const COLORS = ["#fff600", "#ff8a00", "#ff3939", "#ff00b7", "#ab71ff", "#27d7ff", "#00ff24"];

export class Visualizer {
  private mode: VisualMode = "spectrum";
  private port?: chrome.runtime.Port;
  private rendering?: number;
  private frame?: number[];
  private tabId?: number;
  private readonly context: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly button: HTMLButtonElement) {
    this.context = canvas.getContext("2d", { alpha: false })!;
    this.background();
    button.setAttribute("aria-label", "Switch to waveform");
    button.addEventListener("click", () => {
      this.mode = this.mode === "spectrum" ? "waveform" : "spectrum";
      button.textContent = this.mode === "spectrum" ? "Spectrum" : "Waveform";
      button.setAttribute("aria-label", this.mode === "spectrum" ? "Switch to waveform" : "Switch to spectrum");
      this.port?.postMessage({ tabId: this.tabId, mode: this.mode });
      this.frame = undefined;
      this.background();
    });
  }

  bind(tabId?: number) {
    if (this.port && tabId === this.tabId) return;
    this.stop();
    if (tabId === undefined) return;
    this.tabId = tabId;
    const port = chrome.runtime.connect({ name: "sound-crimes-visualizer" });
    this.port = port;
    port.onMessage.addListener((frame: VisualFrame) => {
      if (frame?.type !== "frame" || frame.mode !== this.mode) return;
      this.frame = frame.samples;
      this.rendering ??= requestAnimationFrame(() => {
        this.rendering = undefined;
        this.render();
      });
    });
    port.onDisconnect.addListener(() => {
      if (port === this.port) this.stop();
    });
    port.postMessage({ tabId, mode: this.mode });
  }

  stop() {
    const port = this.port;
    this.port = undefined;
    port?.disconnect();
    if (this.rendering !== undefined) cancelAnimationFrame(this.rendering);
    this.rendering = undefined;
    this.frame = undefined;
    this.tabId = undefined;
    this.background();
  }

  private background() {
    const { width, height } = this.canvas;
    this.context.fillStyle = "#10001c";
    this.context.fillRect(0, 0, width, height);
    this.context.fillStyle = "#40204b";
    for (let y = 8; y < height; y += 8) this.context.fillRect(0, y, width, 1);
    for (let x = 12; x < width; x += 12) this.context.fillRect(x, 0, 1, height);
  }

  private render() {
    const samples = this.frame;
    if (!samples?.length) return;
    this.background();
    const { width, height } = this.canvas;
    if (this.mode === "waveform") {
      let previous = height / 2;
      for (let i = 0; i < samples.length; i++) {
        const y = Math.round((1 - samples[i]! / 255) * (height - 5)) + 2;
        this.context.fillStyle = COLORS[Math.floor(i / 11) % COLORS.length]!;
        this.context.fillRect(Math.floor(i * width / samples.length), Math.min(y, previous), 2, Math.abs(y - previous) + 2);
        previous = y;
      }
      return;
    }
    const bands = 32;
    for (let band = 0; band < bands; band++) {
      const start = Math.floor((samples.length - 1) ** (band / bands));
      const end = Math.max(start + 1, Math.floor((samples.length - 1) ** ((band + 1) / bands)));
      let peak = 0;
      for (let i = start; i < end; i++) peak = Math.max(peak, samples[i] ?? 0);
      const left = Math.floor(band * width / bands);
      this.context.fillStyle = COLORS[band % COLORS.length]!;
      for (let segment = 0; segment < Math.round(peak / 255 * 13); segment++) {
        this.context.fillRect(left + 1, height - 5 - segment * 4, Math.floor(width / bands) - 2, 3);
      }
    }
  }
}
