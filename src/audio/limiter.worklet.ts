// A short look-ahead sample-peak limiter. Linking the gain for both channels
// keeps a loud transient on one side from pulling the stereo image sideways.
const CEILING = 0.966;

class StereoLimiter extends AudioWorkletProcessor {
  private readonly frames = Math.max(1, Math.round(sampleRate * 0.003));
  private readonly release = Math.exp(-1 / (sampleRate * 0.065));
  private readonly left = new Float32Array(this.frames);
  private readonly right = new Float32Array(this.frames);
  private cursor = 0;
  private gain = 1;
  private demand = 1;
  private step = 0;
  private hold = 0;
  private active = false;

  static get parameterDescriptors() {
    return [{ name: "enabled", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" }];
  }

  process([input]: Float32Array[][], [output]: Float32Array[][], params: Record<string, Float32Array>) {
    const outL = output?.[0];
    const outR = output?.[1];
    if (!outL || !outR) return true;
    if (!params.enabled?.[0]) {
      if (this.active) {
        this.left.fill(0);
        this.right.fill(0);
        this.gain = this.demand = 1;
        this.cursor = this.step = this.hold = 0;
        this.active = false;
      }
      return true;
    }
    this.active = true;

    const inL = input?.[0];
    const inR = input?.[1] ?? inL;
    for (let i = 0; i < outL.length; i++) {
      const left = inL?.[i] ?? 0;
      const right = inR?.[i] ?? 0;
      const peak = Math.max(Math.abs(left), Math.abs(right));
      const needed = peak > CEILING ? CEILING / peak : 1;

      if (needed <= this.demand && needed < 1) {
        this.step = Math.max(this.step, (this.gain - needed) / this.frames);
        this.demand = needed;
        this.hold = this.frames + 1;
      }
      if (this.hold > 0) {
        this.hold--;
        this.gain = Math.max(this.demand, this.gain - this.step);
      } else {
        this.step = 0;
        this.demand = 1;
        this.gain = 1 - (1 - this.gain) * this.release;
      }

      const delayedL = this.left[this.cursor]!;
      const delayedR = this.right[this.cursor]!;
      const delayedPeak = Math.max(Math.abs(delayedL), Math.abs(delayedR));
      const gain = Math.min(this.gain, delayedPeak > CEILING ? CEILING / delayedPeak : 1);
      outL[i] = delayedL * gain;
      outR[i] = delayedR * gain;
      this.left[this.cursor] = left;
      this.right[this.cursor] = right;
      this.cursor = (this.cursor + 1) % this.frames;
    }
    return true;
  }
}

registerProcessor("sound-crimes-limiter", StereoLimiter);
