import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { INPUT_SAMPLE_RATE, type AudioSource } from '../src/audio/types.js';
import { encodeWav } from '../src/audio/wav.js';
import type { Phrase } from './phrases.js';
import { noiseLevel, UtteranceSplitter, type Utterance } from './utterances.js';

const CALIBRATION_SECONDS = 1;

export interface SessionOptions {
  /** This person's folder. */
  dir: string;
  phrases: readonly Phrase[];
  source: AudioSource;
  print(line: string): void;
}

/** Asks one person for each phrase in turn and saves it as soon as they've said it. Picks up where it left off. */
export class RecordingSession {
  private next: number;
  private last: number | null = null;

  constructor(private readonly options: SessionOptions) {
    this.next = this.firstMissing();
  }

  get finished(): boolean {
    return this.next >= this.options.phrases.length;
  }

  async run(): Promise<void> {
    if (this.finished) return;
    const { source, print } = this.options;
    const quiet: number[] = [];
    let splitter: UtteranceSplitter | null = null;
    print('Stay quiet for a second...');
    await source.run((frame) => {
      if (this.finished) return;
      if (splitter) return splitter.push(frame);
      quiet.push(...frame);
      if (quiet.length < INPUT_SAMPLE_RATE * CALIBRATION_SECONDS) return;
      splitter = new UtteranceSplitter(noiseLevel(Int16Array.from(quiet)), (utterance) => this.save(utterance));
      this.ask();
    });
  }

  /** Forgets the last phrase and asks for it again. */
  redo(): void {
    if (this.last === null || this.finished) return;
    rmSync(this.file(this.last), { force: true });
    this.next = this.last;
    this.last = null;
    this.options.print('  Removed. Once more:');
    this.ask();
  }

  private save({ audio, seconds, problem }: Utterance): void {
    if (this.finished) return;
    if (problem) {
      this.options.print(`  ✗ ${problem}. Once more:`);
      this.ask();
      return;
    }
    const file = this.file(this.next);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, encodeWav(audio));
    this.options.print(`  ✓ ${seconds.toFixed(1)}s`);
    this.last = this.next;
    this.next = this.firstMissing();
    if (this.finished) this.options.source.stop();
    else this.ask();
  }

  private ask(): void {
    const { phrases, print } = this.options;
    const { say, how } = phrases[this.next] as Phrase;
    print(`\n${this.next + 1}/${phrases.length}  Say${how ? ` ${how}` : ''}:  ${say}`);
  }

  private firstMissing(): number {
    const missing = this.options.phrases.findIndex((_, index) => !existsSync(this.file(index)));
    return missing === -1 ? this.options.phrases.length : missing;
  }

  private file(index: number): string {
    const { kind } = this.options.phrases[index] as Phrase;
    return path.join(this.options.dir, kind, `${String(index + 1).padStart(2, '0')}.wav`);
  }
}

/** Saves every phrase in a recording that contains nothing but "Hey Cora", said again and again with pauses. */
export function importRecording(audio: Int16Array, dir: string, name: string): { saved: number; skipped: number } {
  const usable: Utterance[] = [];
  let skipped = 0;
  const splitter = new UtteranceSplitter(noiseLevel(audio), (utterance) => {
    // "Hey Cora" takes about a second, so anything much longer is something else.
    if (utterance.problem || utterance.seconds > 2.5) skipped++;
    else usable.push(utterance);
  });
  splitter.push(audio);
  splitter.push(new Int16Array(INPUT_SAMPLE_RATE)); // so the last phrase ends too
  const target = path.join(dir, 'wake');
  mkdirSync(target, { recursive: true });
  usable.forEach((utterance, index) => {
    writeFileSync(path.join(target, `${name}-${String(index + 1).padStart(2, '0')}.wav`), encodeWav(utterance.audio));
  });
  return { saved: usable.length, skipped };
}

/** A folder name for a person, such as "ayşe-yılmaz". */
export function folderName(person: string): string {
  const name = person
    .normalize('NFC')
    .toLocaleLowerCase('tr')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  if (!name) throw new Error(`"${person}" is not a usable name`);
  return name;
}
