import { PvRecorder } from '@picovoice/pvrecorder-node';
import { INPUT_FRAME_LENGTH, INPUT_SAMPLE_RATE, type AudioSource } from './types.js';

/** A working microphone always picks up a little noise, so this much complete silence means something is wrong. */
const DEAD_SILENCE_FRAMES = 25; // 2 seconds

export class Microphone implements AudioSource {
  private readonly recorder: PvRecorder;
  private running = false;

  constructor(deviceIndex = -1) {
    try {
      this.recorder = new PvRecorder(INPUT_FRAME_LENGTH, deviceIndex);
    } catch (error) {
      throw new Error(cannotOpen(deviceIndex, error), { cause: error });
    }
    if (this.recorder.sampleRate !== INPUT_SAMPLE_RATE) {
      throw new Error(`Expected a ${INPUT_SAMPLE_RATE} Hz microphone, got ${this.recorder.sampleRate} Hz`);
    }
  }

  async run(onFrame: (frame: Int16Array) => void): Promise<void> {
    this.running = true;
    this.recorder.start();
    let silentFrames = 0;
    try {
      while (this.running) {
        const frame = await this.recorder.read();
        silentFrames = frame.every((sample) => sample === 0) ? silentFrames + 1 : 0;
        if (silentFrames === DEAD_SILENCE_FRAMES) {
          console.warn(`\n! "${this.recorder.getSelectedDevice()}" is sending only silence. Is it muted?\n${permissionHelp()}`);
        }
        onFrame(frame);
      }
    } finally {
      this.recorder.stop();
      this.recorder.release();
    }
  }

  stop(): void {
    this.running = false;
  }
}

function cannotOpen(deviceIndex: number, error: unknown): string {
  // The library's message is always the same; the reason is only in the name of the error class.
  const reason = error instanceof Error ? error.constructor.name.replace(/^PvRecorderStatus/, '') : String(error);
  let devices: string[] = [];
  try {
    devices = PvRecorder.getAvailableDevices();
  } catch {
    /* the same problem can stop it from listing them */
  }
  const lines = [`Could not open the microphone (${reason}, ${process.platform} ${process.arch}).`];
  if (devices.length === 0) {
    lines.push('No microphone was found. Connect one, or a headset, and try again.');
  } else {
    lines.push('Microphones found:', ...devices.map((name, index) => `  ${index}: ${name}`));
    lines.push(
      deviceIndex >= devices.length
        ? `MIC_DEVICE is ${deviceIndex}, which isn't one of these. Change or remove it in .env.`
        : 'Close other apps that use the microphone, or choose another one with MIC_DEVICE=<number> in .env.',
    );
  }
  return [...lines, permissionHelp()].join('\n');
}

function permissionHelp(): string {
  switch (process.platform) {
    case 'darwin':
      return 'Check System Settings > Privacy & Security > Microphone: your terminal app must be on. Restart the terminal afterwards.';
    case 'win32':
      return 'Check Settings > Privacy & security > Microphone: "Let desktop apps access your microphone" must be on.';
    default:
      return 'WSL, containers and remote machines usually have no microphone. Run this directly on your computer.';
  }
}
