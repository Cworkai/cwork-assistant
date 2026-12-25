/** Listens to one audio stream. Feed it consecutive frames of `frameLength` mono 16-bit samples at `sampleRate`. */
export interface WakeWordDetector {
  readonly frameLength: number;
  readonly sampleRate: number;
  process(frame: Int16Array): void;
  release(): void;
}

export type WakeWordListener = (score: number) => void;

export interface WakeWordDetectorFactory {
  create(onDetection: WakeWordListener): WakeWordDetector;
}
