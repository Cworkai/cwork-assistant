import { PvRecorder } from '@picovoice/pvrecorder-node';
import { INPUT_FRAME_LENGTH, INPUT_SAMPLE_RATE, type AudioSource } from './types.js';

export class Microphone implements AudioSource {
  private readonly recorder: PvRecorder;
  private running = false;

  constructor(deviceIndex = -1) {
    this.recorder = new PvRecorder(INPUT_FRAME_LENGTH, deviceIndex);
    if (this.recorder.sampleRate !== INPUT_SAMPLE_RATE) {
      throw new Error(`Expected a ${INPUT_SAMPLE_RATE} Hz microphone, got ${this.recorder.sampleRate} Hz`);
    }
  }

  get name(): string {
    return this.recorder.getSelectedDevice();
  }

  async run(onFrame: (frame: Int16Array) => void): Promise<void> {
    this.running = true;
    this.recorder.start();
    try {
      while (this.running) onFrame(await this.recorder.read());
    } finally {
      this.recorder.stop();
      this.recorder.release();
    }
  }

  stop(): void {
    this.running = false;
  }
}
