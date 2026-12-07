import type { Settings } from "../shared/settings";
import type { VisualMode } from "../shared/messages";

const CROSSFADE = 0.035;
const REVERB_RAMP = 0.09;
const PRE_DELAY = 0.022;
const STEREO: AudioWorkletNodeOptions = {
  numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
  channelCount: 2, channelCountMode: "explicit", channelInterpretation: "speakers",
};

export async function prepareAudio(context: AudioContext) {
  const [response] = await Promise.all([
    fetch(chrome.runtime.getURL("audio/york-minster.wav")),
    context.audioWorklet.addModule(chrome.runtime.getURL("pitch.js")),
    context.audioWorklet.addModule(chrome.runtime.getURL("limiter.js")),
  ]);
  if (!response.ok) throw new Error("The packaged York Minster impulse response could not be loaded.");
  return context.decodeAudioData(await response.arrayBuffer());
}

function ramp(param: AudioParam, target: number, start: number, duration: number, now = start) {
  param.cancelAndHoldAtTime(now);
  if (start > now) param.setValueAtTime(param.value, start);
  param.linearRampToValueAtTime(target, start + duration);
}

function pitchReady(node: AudioWorkletNode): Promise<number> {
  return new Promise((resolve, reject) => {
    function fail() {
      clearTimeout(timer);
      node.port.onmessage = null;
      reject(new Error("The Signalsmith pitch processor could not start."));
    }
    const timer = setTimeout(fail, 4000);
    node.port.onmessage = ({ data }: MessageEvent<{ latency?: number; error?: boolean }>) => {
      if (typeof data.latency !== "number") return fail();
      clearTimeout(timer);
      node.port.onmessage = null;
      resolve(data.latency);
    };
  });
}

export class AudioGraph {
  private readonly input: MediaStreamAudioSourceNode;
  private readonly output: GainNode;
  private readonly bypass: GainNode;
  private readonly processed: GainNode;
  private readonly pitch: AudioWorkletNode;
  private readonly shifted: GainNode;
  private readonly unshifted: GainNode;
  private readonly reverbSend: GainNode;
  private readonly dry: GainNode;
  private readonly convolver: ConvolverNode;
  private readonly preDelay: DelayNode;
  private readonly limiter: AudioWorkletNode;
  private readonly extraNodes: AudioNode[];
  private readonly pitchLatency: Promise<number>;
  private analyser?: AnalyserNode;
  private visualData?: Uint8Array<ArrayBuffer>;
  private effectsOff?: ReturnType<typeof setTimeout>;
  private roomOffAt = 0;
  private pitchOn = false;
  private effectsOn = false;
  private roomConnected = false;
  private lastSettings?: Settings;

  constructor(
    private readonly context: AudioContext,
    stream: MediaStream,
    impulse: AudioBuffer,
    onError: () => void,
  ) {
    this.input = context.createMediaStreamSource(stream);
    this.output = context.createGain();
    this.bypass = context.createGain();
    this.processed = context.createGain();
    this.processed.gain.value = 0;
    this.input.connect(this.bypass).connect(this.output).connect(context.destination);

    this.pitch = new AudioWorkletNode(context, "sound-crimes-pitch", STEREO);
    this.pitchLatency = pitchReady(this.pitch);
    this.shifted = context.createGain();
    this.shifted.gain.value = 0;
    this.unshifted = context.createGain();
    this.reverbSend = context.createGain();
    this.reverbSend.gain.value = 0;
    this.dry = context.createGain();
    this.convolver = context.createConvolver();
    // Set the IR level from stereo energy, independently of the audio device rate.
    this.convolver.normalize = false;
    this.convolver.buffer = impulse;
    const merge = context.createGain();
    const postPitch = context.createGain();
    this.preDelay = context.createDelay(0.1);
    this.preDelay.delayTime.value = PRE_DELAY;
    const lowCut = context.createBiquadFilter();
    lowCut.type = "highpass";
    lowCut.frequency.value = 180;
    lowCut.Q.value = 0.707;
    const highCut = context.createBiquadFilter();
    highCut.type = "lowpass";
    highCut.frequency.value = 5800;
    highCut.Q.value = 0.707;
    const roomLevel = context.createGain();
    let energy = 0;
    for (let c = 0; c < impulse.numberOfChannels; c++) {
      for (const sample of impulse.getChannelData(c)) energy += sample * sample;
    }
    roomLevel.gain.value = 1.45 / Math.sqrt(energy / impulse.numberOfChannels);
    this.limiter = new AudioWorkletNode(context, "sound-crimes-limiter", STEREO);
    this.extraNodes = [merge, postPitch, lowCut, highCut, roomLevel];

    this.input.connect(this.unshifted).connect(postPitch);
    this.input.connect(this.pitch).connect(this.shifted).connect(postPitch);
    postPitch.connect(this.dry).connect(merge);
    postPitch.connect(this.reverbSend).connect(lowCut).connect(highCut).connect(this.preDelay);
    this.convolver.connect(roomLevel).connect(merge);
    merge.connect(this.limiter).connect(this.processed).connect(this.output);
    this.pitch.onprocessorerror = onError;
    this.limiter.onprocessorerror = onError;
  }

  ready() { return this.pitchLatency; }

  async update(settings: Settings) {
    const latency = await this.pitchLatency;
    const t = this.context.currentTime;
    const { pitch, reverb } = settings;
    if (pitch !== this.lastSettings?.pitch) this.setPitch(pitch, t, latency);
    if (reverb !== this.lastSettings?.reverb) this.setRoom(reverb, t);
    this.lastSettings = settings;

    clearTimeout(this.effectsOff);
    if (pitch || reverb) this.setEffects(true, t);
    if (!reverb && (this.roomConnected || (!pitch && this.effectsOn))) this.finishRoom();
  }

  private setPitch(pitch: number, t: number, latency: number) {
    const enabled = this.pitch.parameters.get("enabled")!;
    const semitones = this.pitch.parameters.get("semitones")!;
    semitones.cancelAndHoldAtTime(t);
    semitones.setTargetAtTime(pitch, t, 0.018);

    if (pitch && !this.pitchOn) {
      enabled.cancelScheduledValues(t);
      enabled.setValueAtTime(1, t);
      this.pitchOn = true;
      const warm = t + latency + 0.01;
      ramp(this.shifted.gain, 1, warm, CROSSFADE, t);
      ramp(this.unshifted.gain, 0, warm, CROSSFADE, t);
    } else if (!pitch && this.pitchOn) {
      ramp(this.shifted.gain, 0, t, CROSSFADE);
      ramp(this.unshifted.gain, 1, t, CROSSFADE);
      enabled.setValueAtTime(0, t + CROSSFADE + 0.01);
      // A later nonzero update must cancel the pending disable, even if it
      // arrives during the crossfade.
      this.pitchOn = false;
    }
  }

  private setRoom(percent: number, t: number) {
    const amount = percent / 100;
    if (amount > 0 && !this.roomConnected) {
      this.preDelay.connect(this.convolver);
      this.roomConnected = true;
    }
    if (percent === 0 && this.lastSettings?.reverb) {
      this.roomOffAt = t + REVERB_RAMP + PRE_DELAY + this.convolver.buffer!.duration;
    }
    // Smooth the send, so changing the slider never gain-modulates existing tails.
    ramp(this.reverbSend.gain, 0.95 * Math.pow(amount, 1.25), t, REVERB_RAMP);
    ramp(this.dry.gain, 1 - 0.28 * amount, t, REVERB_RAMP);
  }

  private finishRoom() {
    const wait = Math.max(this.roomOffAt - this.context.currentTime, CROSSFADE + 0.015);
    this.effectsOff = setTimeout(() => {
      if (this.lastSettings?.reverb) return;
      const now = this.context.currentTime;
      if (now < this.roomOffAt) return this.finishRoom();
      if (!this.lastSettings?.pitch) this.setEffects(false, now);
      if (this.roomConnected) {
        this.preDelay.disconnect(this.convolver);
        this.roomConnected = false;
      }
    }, wait * 1000 + 15);
  }

  private setEffects(on: boolean, t: number) {
    if (on === this.effectsOn) return;
    const enabled = this.limiter.parameters.get("enabled")!;
    enabled.cancelScheduledValues(t);
    const start = on ? t + 0.008 : t;
    enabled.setValueAtTime(on ? 1 : 0, on ? t : start + CROSSFADE + 0.008);
    ramp(this.processed.gain, on ? 1 : 0, start, CROSSFADE, t);
    ramp(this.bypass.gain, on ? 0 : 1, start, CROSSFADE, t);
    this.effectsOn = on;
  }

  fadeOut() {
    ramp(this.output.gain, 0, this.context.currentTime, 0.012);
  }

  visualize(mode: VisualMode) {
    if (!this.analyser) {
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.minDecibels = -82;
      this.analyser.maxDecibels = -14;
      this.analyser.smoothingTimeConstant = 0.65;
      this.output.connect(this.analyser);
      this.visualData = new Uint8Array(this.analyser.frequencyBinCount);
    }
    const data = this.visualData!;
    if (mode === "spectrum") this.analyser.getByteFrequencyData(data);
    else this.analyser.getByteTimeDomainData(data);
    return Array.from(data);
  }

  stopVisualizing() {
    if (!this.analyser) return;
    this.output.disconnect(this.analyser);
    this.analyser.disconnect();
    this.analyser = undefined;
    this.visualData = undefined;
  }

  dispose() {
    clearTimeout(this.effectsOff);
    this.pitch.port.close();
    this.limiter.port.close();
    for (const node of [
      this.input, this.output, this.bypass, this.processed, this.pitch, this.shifted,
      this.unshifted, this.preDelay, this.reverbSend, this.dry, this.convolver,
      this.limiter, ...this.extraNodes,
    ]) node.disconnect();
  }
}
