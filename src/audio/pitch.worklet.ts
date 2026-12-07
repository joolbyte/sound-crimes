import createStretch from "virtual:signalsmith-wasm";

const CHANNELS = 2;

class StereoPitch extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "semitones", defaultValue: 0, minValue: -12, maxValue: 12, automationRate: "k-rate" },
      { name: "enabled", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
    ];
  }

  private dsp?: Awaited<ReturnType<typeof createStretch>>;
  private buffers: Float32Array[] = [];
  private memory?: ArrayBufferLike;
  private pointer = 0;
  private capacity = 0;
  private running = false;
  private lastPitch = NaN;

  constructor() {
    super();
    void this.initialize().catch(() => this.port.postMessage({ error: true }));
  }

  private async initialize() {
    const dsp = await createStretch();
    dsp._main();
    // The analysis window trades low-end resolution for lower video lip-sync offset.
    // Split the spectral work across render quanta to reduce deadline spikes.
    dsp._configure(CHANNELS, Math.round(sampleRate * 0.048), Math.round(sampleRate * 0.012), true);
    dsp._reset();
    const latency = dsp._inputLatency() + dsp._outputLatency();
    this.dsp = dsp;
    this.allocate(Math.max(latency, 128));
    this.port.postMessage({ latency: latency / sampleRate });
  }

  private allocate(capacity: number) {
    this.capacity = capacity;
    this.pointer = this.dsp!._setBuffers(CHANNELS, capacity);
    this.updateViews();
  }

  private updateViews() {
    const dsp = this.dsp!;
    this.memory = dsp.exports?.memory.buffer ?? dsp.HEAP8!.buffer;
    this.buffers = Array.from({ length: CHANNELS * 2 }, (_, channel) =>
      new Float32Array(this.memory!, this.pointer + channel * this.capacity * 4, this.capacity));
  }

  process([input]: Float32Array[][], [output]: Float32Array[][], params: Record<string, Float32Array>) {
    const dsp = this.dsp;
    const size = output?.[0]?.length ?? 0;
    if (!dsp || !size || !params.enabled?.[0]) {
      if (this.running) {
        dsp?._reset();
        this.running = false;
        this.lastPitch = NaN;
      }
      return true;
    }

    if (size > this.capacity) this.allocate(size);
    this.running = true;
    const semitones = params.semitones?.[0] ?? 0;
    if (semitones !== this.lastPitch) {
      dsp._setTransposeSemitones(semitones, Math.min(8000 / sampleRate, 0.49));
      this.lastPitch = semitones;
    }
    for (let channel = 0; channel < CHANNELS; channel++) {
      const source = input?.[channel] ?? input?.[0];
      const target = this.buffers[channel]!;
      if (source) target.set(source);
      else target.fill(0, 0, size);
    }

    // Exactly one output frame per captured input frame. The media element owns tempo.
    dsp._process(size, size);
    if (this.memory !== (dsp.exports?.memory.buffer ?? dsp.HEAP8!.buffer)) this.updateViews();
    for (let channel = 0; channel < CHANNELS; channel++) {
      const source = this.buffers[CHANNELS + channel]!;
      const target = output![channel]!;
      for (let i = 0; i < size; i++) target[i] = source[i]!;
    }
    return true;
  }
}

registerProcessor("sound-crimes-pitch", StereoPitch);
