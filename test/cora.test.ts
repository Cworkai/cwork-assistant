import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Cora, type CoraOptions } from '../src/cora.js';
import type { TranscriberCallbacks } from '../src/soniox/stt.js';

function setup(overrides: Partial<CoraOptions> = {}) {
  const log: string[] = [];
  const sessions: Array<{ callbacks: TranscriberCallbacks; frames: number; closed: boolean }> = [];
  const cora = new Cora({
    openTranscriber(callbacks) {
      const session = { callbacks, frames: 0, closed: false };
      sessions.push(session);
      return { send: () => void session.frames++, close: () => void (session.closed = true) };
    },
    voice: {
      prepare() {},
      async speak(text, language, onAudio, signal) {
        await sleep(5);
        if (signal?.aborted) return;
        log.push(`speak ${language}: ${text}`);
        onAudio(new Int16Array(10));
      },
    },
    agent: {
      async handle(command) {
        log.push(`do: ${command}`);
        return `${command} tamam`;
      },
    },
    speaker: { play: (pcm) => void log.push(`play ${pcm.length}`), stop: () => void log.push('stop') },
    events: {
      listening() {},
      partial() {},
      falseAlarm: (text) => log.push(`false alarm: ${text}`),
      nothingSaid: () => log.push('nothing said'),
      command() {},
      reply() {},
      speaking() {},
      error: (error) => log.push(`error: ${error.message}`),
    },
    ...overrides,
  });
  const say = (text: string, language = 'tr', endMs = 5_000) =>
    sessions.at(-1)?.callbacks.onSegment({ text, language, endMs, endpointDelayMs: 0 });
  return { cora, log, sessions, say };
}

const frame = new Int16Array(1_280);

test('wake word: includes the audio from just before it, then does the request and answers', async () => {
  const { cora, log, sessions, say } = setup();
  for (let i = 0; i < 100; i++) cora.hear(frame);
  cora.wake('wake-word');
  assert.equal(sessions[0]?.frames, 25, '2 seconds of 80 ms frames');
  cora.hear(frame);
  assert.equal(sessions[0]?.frames, 26);
  say('tamam. Hey Kora, task aç');
  await cora.settled();
  assert.equal(sessions[0]?.closed, true);
  assert.ok(log.includes('do: task aç'));
  assert.ok(log.includes('speak tr: task aç tamam'));
});

test('waits for the request when only her name was said', async () => {
  const { cora, log, sessions, say } = setup();
  cora.wake('wake-word');
  say('Hey Cora.');
  assert.equal(sessions[0]?.closed, false);
  say('Open a task', 'en');
  await cora.settled();
  assert.ok(log.includes('do: Open a task'));
  assert.ok(log.includes('speak en: Open a task tamam'));
});

test('ignores a false alarm from the wake word model', async () => {
  const { cora, log, sessions, say } = setup();
  cora.wake('wake-word');
  say('Koray toplantıya geliyor');
  await cora.settled();
  assert.equal(sessions[0]?.closed, true);
  assert.ok(log.includes('false alarm: Koray toplantıya geliyor'));
  assert.ok(!log.some((line) => line.startsWith('do:')));
});

test('the end of an earlier sentence is not a false alarm', async () => {
  const { cora, log, sessions, say } = setup();
  for (let i = 0; i < 100; i++) cora.hear(frame);
  cora.wake('wake-word');
  say('o zaman öyle yapalım.', 'tr', 700);
  assert.equal(sessions[0]?.closed, false);
  say('Hey Kora, task aç', 'tr', 3_000);
  await cora.settled();
  assert.ok(log.includes('do: task aç'));
});

test('calling her again interrupts her voice but not her work', async () => {
  let finish = (_: string): void => {};
  const { cora, log, say } = setup({ agent: { handle: () => new Promise((resolve) => (finish = resolve)) } });
  cora.wake('manual');
  say('uzun iş');
  cora.wake('manual');
  finish('bitti');
  await cora.settled();
  assert.ok(!log.includes('speak tr: bitti'));
  assert.equal(log.filter((line) => line === 'stop').length, 2);
});

test('goes back to sleep in silence, but not while someone is still talking', async () => {
  const { cora, log, sessions } = setup({ silenceTimeoutMs: 60 });
  cora.wake('manual');
  for (let i = 0; i < 5; i++) {
    await sleep(30);
    sessions[0]?.callbacks.onPartial('uzun bir istek');
  }
  assert.equal(sessions[0]?.closed, false);
  await sleep(120);
  assert.equal(sessions[0]?.closed, true);
  assert.ok(log.includes('nothing said'));
});

test('apologizes out loud when something fails', async () => {
  const { cora, log, say } = setup({
    agent: {
      handle: async () => {
        throw new Error('Linear is down');
      },
    },
  });
  cora.wake('manual');
  say('task aç');
  await cora.settled();
  assert.ok(log.includes('error: Linear is down'));
  assert.ok(log.some((line) => line.startsWith('speak tr: Üzgünüm')));
});

test('plays the prepared acknowledgement before starting to think', async () => {
  const { cora, log, say } = setup();
  await cora.warmUp();
  log.length = 0;
  cora.wake('manual');
  say('task aç');
  await cora.settled();
  assert.ok(log.indexOf('play 10') < log.indexOf('do: task aç') && log.includes('play 10'));
});
