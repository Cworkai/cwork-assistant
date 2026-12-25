/** Everything Cora hears is mono 16-bit PCM at this rate. Attendee can send this format too. */
export const INPUT_SAMPLE_RATE = 16_000;
/** 80 ms, the chunk size the wake word model works in. */
export const INPUT_FRAME_LENGTH = 1_280;
/** Everything Cora says is mono 16-bit PCM at this rate. Attendee accepts this too. */
export const OUTPUT_SAMPLE_RATE = 24_000;

export interface AudioSource {
  /** Calls `onFrame` with INPUT_FRAME_LENGTH samples at a time until the source ends or is stopped. */
  run(onFrame: (frame: Int16Array) => void): Promise<void>;
  stop(): void;
}

export interface AudioSink {
  /** Queues audio after whatever is already playing. */
  play(pcm: Int16Array): void;
  /** Drops everything that hasn't been played yet. */
  stop(): void;
}
