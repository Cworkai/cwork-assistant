import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { INPUT_FRAME_LENGTH, INPUT_SAMPLE_RATE, type AudioSource } from './types.js';

/** Silence after the recording, so the last command is recognized as finished. */
const TRAILING_SILENCE_SECONDS = 4;

export function parseWav(file: Buffer): Int16Array {
  if (file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let formatOk = false;
  for (let offset = 12; offset + 8 <= file.length; ) {
    const id = file.toString('ascii', offset, offset + 4);
    const size = file.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      const channels = file.readUInt16LE(body + 2);
      const sampleRate = file.readUInt32LE(body + 4);
      const bits = file.readUInt16LE(body + 14);
      if (channels !== 1 || sampleRate !== INPUT_SAMPLE_RATE || bits !== 16) {
        throw new Error(
          `The recording must be 16 kHz, mono, 16-bit; this one is ${sampleRate} Hz, ${channels} channel(s), ${bits}-bit. ` +
            'Convert it with: afconvert -f WAVE -d LEI16@16000 -c 1 input.m4a output.wav',
        );
      }
      formatOk = true;
    } else if (id === 'data') {
      if (!formatOk) throw new Error('The WAV file has no format information');
      const samples = new Int16Array(Math.floor(Math.min(size, file.length - body) / 2));
      for (let i = 0; i < samples.length; i++) samples[i] = file.readInt16LE(body + i * 2);
      return samples;
    }
    offset = body + size + (size % 2);
  }
  throw new Error('The WAV file has no audio');
}

export function encodeWav(samples: Int16Array): Buffer {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write('RIFF', 0, 'ascii');
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8, 'ascii');
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20); // uncompressed
  file.writeUInt16LE(1, 22); // mono
  file.writeUInt32LE(INPUT_SAMPLE_RATE, 24);
  file.writeUInt32LE(INPUT_SAMPLE_RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36, 'ascii');
  file.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => file.writeInt16LE(sample, 44 + i * 2));
  return file;
}

/** Plays a recording into Cora at normal speed, as if it were happening live. */
export class Recording implements AudioSource {
  private running = false;

  private constructor(private readonly samples: Int16Array) {}

  static async open(path: string): Promise<Recording> {
    const audio = parseWav(await readFile(path));
    const samples = new Int16Array(audio.length + INPUT_SAMPLE_RATE * TRAILING_SILENCE_SECONDS);
    samples.set(audio);
    return new Recording(samples);
  }

  async run(onFrame: (frame: Int16Array) => void): Promise<void> {
    this.running = true;
    const startedAt = performance.now();
    for (let at = 0; this.running && at + INPUT_FRAME_LENGTH <= this.samples.length; at += INPUT_FRAME_LENGTH) {
      const dueAt = startedAt + ((at + INPUT_FRAME_LENGTH) / INPUT_SAMPLE_RATE) * 1_000;
      await sleep(Math.max(0, dueAt - performance.now()));
      onFrame(this.samples.slice(at, at + INPUT_FRAME_LENGTH));
    }
  }

  stop(): void {
    this.running = false;
  }
}
