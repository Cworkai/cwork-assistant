import { setTimeout as sleep } from 'node:timers/promises';
import { PvSpeaker } from '@picovoice/pvspeaker-node';
import { OUTPUT_SAMPLE_RATE, type AudioSink } from './types.js';

/** Audio handed to the device can't be taken back, so this is how long Cora keeps talking after an interruption. */
const MAX_AHEAD_MS = 200;
const REFILL_INTERVAL_MS = 40;
/** The library only accepts whole seconds. It never fills up, because of MAX_AHEAD_MS. */
const DEVICE_BUFFER_SECONDS = 1;

export class Speaker implements AudioSink {
  private readonly device: PvSpeaker;
  private readonly timer: NodeJS.Timeout;
  private queue: Int16Array[] = [];
  /** When the device will have played everything it was given. */
  private deviceEmptyAt = 0;

  constructor(deviceIndex = -1) {
    this.device = new PvSpeaker(OUTPUT_SAMPLE_RATE, 16, { bufferSizeSecs: DEVICE_BUFFER_SECONDS, deviceIndex });
    this.device.start();
    this.timer = setInterval(() => this.refill(), REFILL_INTERVAL_MS);
  }

  play(pcm: Int16Array): void {
    if (pcm.length === 0) return;
    this.queue.push(pcm);
    this.refill();
  }

  stop(): void {
    this.queue = [];
  }

  /** Resolves once everything queued has been played. */
  async finished(): Promise<void> {
    while (this.queue.length > 0) await sleep(REFILL_INTERVAL_MS);
    await sleep(Math.max(0, this.deviceEmptyAt - performance.now()));
  }

  release(): void {
    clearInterval(this.timer);
    this.device.stop();
    this.device.release();
  }

  private refill(): void {
    const now = performance.now();
    this.deviceEmptyAt = Math.max(this.deviceEmptyAt, now);
    let room = Math.floor(((MAX_AHEAD_MS - (this.deviceEmptyAt - now)) / 1_000) * OUTPUT_SAMPLE_RATE);
    while (room > 0 && this.queue.length > 0) {
      const next = this.queue[0] as Int16Array;
      const written = this.device.write(next.slice(0, room).buffer);
      if (written === 0) return;
      this.deviceEmptyAt += (written / OUTPUT_SAMPLE_RATE) * 1_000;
      room -= written;
      if (written < next.length) this.queue[0] = next.subarray(written);
      else this.queue.shift();
    }
  }
}
