declare const sampleRate: number;

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(name: string, processorCtor: typeof AudioWorkletProcessor): void;

declare module "virtual:signalsmith-wasm" {
  interface Stretch {
    HEAP8?: Int8Array;
    exports?: { memory: WebAssembly.Memory };
    _main(): void;
    _configure(channels: number, block: number, interval: number, split: boolean): void;
    _reset(): void;
    _inputLatency(): number;
    _outputLatency(): number;
    _setBuffers(channels: number, length: number): number;
    _setTransposeSemitones(semitones: number, tonality: number): void;
    _process(inputFrames: number, outputFrames: number): void;
  }

  export default function createStretch(): Promise<Stretch>;
}
