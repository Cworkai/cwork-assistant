import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { openTranscriber, type Segment } from '../src/soniox/stt.js';
import { pronounceable, SonioxVoice } from '../src/soniox/tts.js';

async function server(t: TestContext, onConnection: (ws: WebSocket, authorization: string | undefined) => void): Promise<string> {
  const wss = new WebSocketServer({ port: 0 });
  await once(wss, 'listening');
  wss.on('connection', (ws, request) => onConnection(ws, request.headers.authorization));
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
  return `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
}

const frame = (): Int16Array => new Int16Array(1_600).fill(7); // 100 ms

test('speech-to-text sends the settings, then all audio, and reports a finished segment', async (t) => {
  let config: Record<string, unknown> = {};
  let audioBytes = 0;
  let authorization: string | undefined;
  const url = await server(t, (ws, auth) => {
    authorization = auth;
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const text = data.toString();
        if (text) config = JSON.parse(text) as Record<string, unknown>;
        return;
      }
      audioBytes += (data as Buffer).length;
      if (audioBytes < 5 * 3_200) return;
      ws.send(JSON.stringify({ tokens: [{ text: 'Bir ', is_final: true, end_ms: 100, language: 'tr' }, { text: 'tas', is_final: false }] }));
      ws.send(
        JSON.stringify({
          tokens: [
            { text: 'login', is_final: true, end_ms: 200, language: 'en' },
            { text: ' görevi aç.', is_final: true, end_ms: 300, language: 'tr' },
            { text: '<end>', is_final: true },
          ],
        }),
      );
    });
  });

  const partials: string[] = [];
  const segment = await new Promise<Segment>((resolve, reject) => {
    const transcriber = openTranscriber(
      { apiKey: 'key', languages: ['tr', 'en'], terms: ['Cora'], url },
      { onPartial: (text) => partials.push(text), onSegment: resolve, onError: reject },
    );
    for (let i = 0; i < 5; i++) transcriber.send(frame()); // before the connection is open
    t.after(() => transcriber.close());
  });

  assert.equal(authorization, 'Bearer key');
  assert.equal(config.model, 'stt-rt-v6');
  assert.equal(config.audio_format, 'pcm_s16le');
  assert.deepEqual(config.language_hints, ['tr', 'en']);
  assert.equal('api_key' in config, false);
  assert.equal(partials[0], 'Bir tas');
  assert.deepEqual(segment, { text: 'Bir login görevi aç.', language: 'tr', endMs: 300, endpointDelayMs: 200 });
});

test('speech-to-text reports an error once', async (t) => {
  const url = await server(t, (ws) => {
    ws.send(JSON.stringify({ tokens: [], error_code: 401, error_type: 'unauthenticated', error_message: 'Bad key' }));
    ws.close();
  });
  const errors: Error[] = [];
  openTranscriber({ apiKey: 'bad', languages: ['tr'], terms: [], url }, { onPartial() {}, onSegment() {}, onError: (e) => errors.push(e) });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(errors.length, 1);
  assert.match(errors[0]?.message ?? '', /unauthenticated: Bad key/);
});

test('text-to-speech returns intact samples even when a chunk splits one', async (t) => {
  const sent: Array<Record<string, unknown>> = [];
  const url = await server(t, (ws) =>
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      sent.push(message);
      if (!message.text_end) return;
      const bytes = Buffer.from(Int16Array.from([1, -2, 3, -4]).buffer);
      const { stream_id } = message;
      ws.send(JSON.stringify({ stream_id, audio: bytes.subarray(0, 3).toString('base64') }));
      ws.send(JSON.stringify({ stream_id, audio: bytes.subarray(3).toString('base64'), audio_end: true }));
      ws.send(JSON.stringify({ stream_id, terminated: true }));
    }),
  );
  const voice = new SonioxVoice({ apiKey: 'key', voice: 'Adrian', url });
  for (let i = 0; i < 2; i++) {
    const samples: number[] = [];
    await voice.speak('Ben Cora.', 'tr', (pcm) => samples.push(...pcm));
    assert.deepEqual(samples, [1, -2, 3, -4]);
  }
  assert.equal(sent[0]?.language, 'tr');
  assert.equal(sent[1]?.text, 'Ben Kora.');
});

test('text-to-speech stops when interrupted and rejects on an error', async (t) => {
  const url = await server(t, (ws) =>
    ws.on('message', (data) => {
      const { stream_id, voice } = JSON.parse(data.toString()) as Record<string, unknown>;
      if (voice === 'Nobody') ws.send(JSON.stringify({ stream_id, error_code: 400, error_type: 'invalid_request', error_message: 'Invalid voice' }));
    }),
  );
  const interrupted = new AbortController();
  setTimeout(() => interrupted.abort(), 50);
  await new SonioxVoice({ apiKey: 'key', voice: 'Adrian', url }).speak('Uzun bir cevap', 'tr', () => {}, interrupted.signal);
  await assert.rejects(new SonioxVoice({ apiKey: 'key', voice: 'Nobody', url }).speak('Selam', 'tr', () => {}), /Invalid voice/);
});

test('her name is spelled so that a Turkish voice says it right', () => {
  assert.equal(pronounceable('Ben Cora, Cwork asistanı', 'tr'), 'Ben Kora, Cwork asistanı');
  assert.equal(pronounceable('I am Cora', 'en'), 'I am Cora');
});
