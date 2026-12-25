import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AudioSource } from '../src/audio/types.js';
import { encodeWav, parseWav } from '../src/audio/wav.js';
import type { Phrase } from '../training/phrases.js';
import { folderName, importRecording, RecordingSession } from '../training/session.js';
import { noiseLevel, UtteranceSplitter, type Utterance } from '../training/utterances.js';

const RATE = 16_000;
const noise = (seconds: number, level = 40): Int16Array => Int16Array.from({ length: RATE * seconds }, (_, i) => Math.sin(i * 12.9898) * level);
const voice = (seconds: number, level = 4_000): Int16Array => Int16Array.from({ length: RATE * seconds }, (_, i) => Math.sin(i / 8) * level);
const join = (...parts: Int16Array[]): Int16Array => Int16Array.from(parts.flatMap((part) => [...part]));

function split(audio: Int16Array, chunk = 1_280): Utterance[] {
  const found: Utterance[] = [];
  const splitter = new UtteranceSplitter(noiseLevel(audio), (utterance) => found.push(utterance));
  for (let at = 0; at < audio.length; at += chunk) splitter.push(audio.slice(at, at + chunk));
  return found;
}

function folder(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cora-test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

test('cuts out each phrase with a little sound around it', () => {
  const found = split(join(noise(1.5), voice(0.9), noise(1.5), voice(0.3), noise(0.3), voice(0.4), noise(1)));
  assert.deepEqual(found.map((u) => [u.seconds, u.problem]), [[0.9, null], [1, null]], 'a short pause inside a phrase does not split it');
  assert.ok(Math.abs((found[0]?.audio.length ?? 0) / RATE - 2.4) < 0.05, '1 s before + 0.9 s + 0.5 s after');
});

test('hears quiet speech, ignores clicks, and rejects clipped or endless audio', () => {
  assert.equal(split(join(noise(1), voice(0.8, 350), noise(1))).length, 1);
  assert.equal(split(join(noise(1), voice(0.1), noise(1))).length, 0);
  assert.match(split(join(noise(1), voice(0.8, 32_767), noise(1)))[0]?.problem ?? '', /too loud/);
  assert.match(split(join(noise(3), voice(6), noise(1)))[0]?.problem ?? '', /too long/);
});

test('a clip never contains the previous phrase', () => {
  const [, second] = split(join(noise(1), voice(0.8), noise(0.6), voice(0.8), noise(1)));
  assert.ok((second?.audio.length ?? 0) / RATE <= 0.6 + 0.8 + 0.5 + 0.02);
});

test('WAV files survive a round trip', () => {
  const audio = Int16Array.from([0, 1, -1, 32_767, -32_768]);
  assert.deepEqual(parseWav(encodeWav(audio)), audio);
});

/** Plays the given audio, one part per phrase, calling `after` when each part ends. */
class Script implements AudioSource {
  private stopped = false;
  constructor(
    private readonly parts: Int16Array[],
    private readonly after: (part: number) => void = () => {},
  ) {}
  async run(onFrame: (frame: Int16Array) => void): Promise<void> {
    for (const [index, part] of this.parts.entries()) {
      for (let at = 0; at + 1_280 <= part.length && !this.stopped; at += 1_280) onFrame(part.slice(at, at + 1_280));
      if (!this.stopped) this.after(index);
    }
  }
  stop(): void {
    this.stopped = true;
  }
}

const phrases: Phrase[] = [
  { kind: 'wake', say: 'Hey Cora' },
  { kind: 'request', say: 'Hey Cora, bir task aç' },
  { kind: 'other', say: 'Hey Koray' },
];
const spoken = (): Int16Array => join(noise(0.5), voice(0.8), noise(1));

test('a session saves each phrase, can redo one, and continues later', async (t) => {
  const dir = folder(t);
  const lines: string[] = [];
  const print = (line: string): void => void lines.push(line);

  const first: RecordingSession = new RecordingSession({
    dir,
    phrases,
    print,
    source: new Script([noise(1.1), spoken(), spoken(), spoken()], (part) => {
      if (part === 2) first.redo(); // the second phrase was wrong; the third part is the second attempt
    }),
  });
  await first.run();
  assert.equal(first.finished, false);
  assert.deepEqual([existsSync(`${dir}/wake/01.wav`), existsSync(`${dir}/request/02.wav`), existsSync(`${dir}/other/03.wav`)], [true, true, false]);

  const second = new RecordingSession({ dir, phrases, print, source: new Script([noise(1.1), spoken(), spoken()]) });
  lines.length = 0;
  await second.run();
  assert.ok(lines.some((line) => line.includes('3/3') && line.includes('Hey Koray')));
  assert.equal(second.finished, true);
  assert.deepEqual(readdirSync(`${dir}/other`), ['03.wav']);
  assert.equal(new RecordingSession({ dir, phrases, print, source: new Script([]) }).finished, true);
});

test('imports a memo of repeated phrases and skips long ones', (t) => {
  const dir = folder(t);
  const memo = join(noise(1), voice(0.8), noise(1), voice(0.9), noise(1), voice(4), noise(1), voice(0.8));
  assert.deepEqual(importRecording(memo, dir, 'memo-ayse'), { saved: 3, skipped: 1 });
  assert.deepEqual(readdirSync(`${dir}/wake`), ['memo-ayse-01.wav', 'memo-ayse-02.wav', 'memo-ayse-03.wav']);
  assert.ok(parseWav(readFileSync(`${dir}/wake/memo-ayse-03.wav`)).length > RATE);
});

test('makes safe folder names', () => {
  assert.equal(folderName('Ayşe Yılmaz'), 'ayşe-yılmaz');
  assert.equal(folderName('../../IŞIL'), 'ışıl');
  assert.throws(() => folderName('../'));
});
