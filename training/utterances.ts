import { INPUT_SAMPLE_RATE } from '../src/audio/types.js';

const WINDOW = INPUT_SAMPLE_RATE / 50; // 20 ms
const windows = (seconds: number): number => Math.round(seconds * 50);

/** Kept around each phrase, because the wake word model also looks at what comes just before it. */
const BEFORE = windows(1);
const AFTER = windows(0.5);
/** A pause this long ends a phrase. Shorter ones, as in "Hey... Cora", don't. */
const PAUSE = windows(0.5);
/** Shorter sounds are clicks and coughs. */
const MIN_SPEECH = windows(0.2);
const START = windows(0.06);

const MIN_THRESHOLD = 120;
const CLIPPED = 32_700;
const MAX_SECONDS = 5;

export interface Utterance {
  /** The phrase, with a little of the sound around it. */
  audio: Int16Array;
  /** Length of the phrase alone. */
  seconds: number;
  /** Why it can't be used, if it can't. */
  problem: string | null;
}

function loudness(window: Int16Array): number {
  let sum = 0;
  for (const sample of window) sum += sample * sample;
  return Math.sqrt(sum / window.length);
}

/** How loud it is when nobody talks: the quietest fifth of the audio. */
export function noiseLevel(audio: Int16Array): number {
  const levels: number[] = [];
  for (let at = 0; at + WINDOW <= audio.length; at += WINDOW) levels.push(loudness(audio.subarray(at, at + WINDOW)));
  return levels.sort((a, b) => a - b)[Math.floor(levels.length / 5)] ?? 0;
}

/** Cuts a stream of audio into phrases, using the pauses between them. */
export class UtteranceSplitter {
  private readonly threshold: number;
  private rest = new Int16Array(0);
  private kept: Int16Array[] = [];
  private speaking = false;
  /** Windows in a row that are loud (before a phrase) or quiet (during one). */
  private streak = 0;
  private speechStart = 0;

  constructor(
    noise: number,
    private readonly onUtterance: (utterance: Utterance) => void,
  ) {
    this.threshold = Math.max(noise * 3, MIN_THRESHOLD);
  }

  push(audio: Int16Array): void {
    const joined = new Int16Array(this.rest.length + audio.length);
    joined.set(this.rest);
    joined.set(audio, this.rest.length);
    let at = 0;
    for (; at + WINDOW <= joined.length; at += WINDOW) this.step(joined.slice(at, at + WINDOW));
    this.rest = joined.slice(at);
  }

  private step(window: Int16Array): void {
    this.kept.push(window);
    const loud = loudness(window) >= this.threshold;
    if (!this.speaking) {
      this.streak = loud ? this.streak + 1 : 0;
      if (this.streak >= START) {
        this.speaking = true;
        this.speechStart = this.kept.length - this.streak;
        this.streak = 0;
      } else if (this.kept.length > BEFORE + START) {
        this.kept.shift();
      }
      return;
    }
    this.streak = loud ? 0 : this.streak + 1;
    if (this.streak < Math.max(PAUSE, AFTER)) return;

    const speechEnd = this.kept.length - this.streak;
    const audio = concat(this.kept.slice(Math.max(0, this.speechStart - BEFORE), speechEnd + AFTER));
    const length = speechEnd - this.speechStart;
    this.kept = this.kept.slice(speechEnd); // only the pause, so the next phrase doesn't start with the end of this one
    this.speaking = false;
    this.streak = 0;
    if (length >= MIN_SPEECH) this.onUtterance({ audio, seconds: length / 50, problem: findProblem(audio, length / 50) });
  }
}

function findProblem(audio: Int16Array, seconds: number): string | null {
  if (seconds > MAX_SECONDS) return 'that was too long';
  if (audio.some((sample) => Math.abs(sample) >= CLIPPED)) return 'too loud, move back a little';
  return null;
}

function concat(parts: readonly Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
