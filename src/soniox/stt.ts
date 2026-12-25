import WebSocket from 'ws';
import { INPUT_SAMPLE_RATE } from '../audio/types.js';

export const STT_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
const MODEL = 'stt-rt-v6';

/**
 * How quickly Soniox decides someone has finished talking. A higher level or a shorter delay makes Cora react sooner,
 * but she'll cut in more often when someone pauses mid-sentence. Level is 0-3, delay is 500-3000 ms.
 */
const ENDPOINT_LATENCY_LEVEL = 1;
const MAX_ENDPOINT_DELAY_MS = 1_500;

export interface Segment {
  text: string;
  /** The language most of it was spoken in, such as "tr" or "en". */
  language: string;
  /** When the last word ended, counted from the first audio sent. */
  endMs: number;
  /** How long after the last word Soniox decided the speaker was done. */
  endpointDelayMs: number;
}

export interface TranscriberCallbacks {
  /** Text so far, which may still change. */
  onPartial(text: string): void;
  /** The speaker paused; this text won't change. */
  onSegment(segment: Segment): void;
  onError(error: Error): void;
}

export interface Transcriber {
  send(pcm: Int16Array): void;
  close(): void;
}

export interface TranscriberOptions {
  apiKey: string;
  languages: readonly string[];
  /** Names and words Soniox should expect, such as teammates and products. */
  terms: readonly string[];
  url?: string;
}

interface Token {
  text: string;
  is_final: boolean;
  end_ms?: number;
  language?: string;
}

interface SttMessage {
  tokens?: Token[];
  error_type?: string;
  error_message?: string;
}

/** One live connection to Soniox. Audio sent before it's connected is kept and sent once it is. */
export function openTranscriber(options: TranscriberOptions, callbacks: TranscriberCallbacks): Transcriber {
  const ws = new WebSocket(options.url ?? STT_URL, { headers: { Authorization: `Bearer ${options.apiKey}` } });
  let waiting: Int16Array[] = [];
  let sentSamples = 0;
  let final: Token[] = [];
  let closed = false;

  const fail = (error: Error): void => {
    if (closed) return;
    close();
    callbacks.onError(error);
  };

  const sendAudio = (pcm: Int16Array): void => {
    sentSamples += pcm.length;
    ws.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    waiting = [];
    if (ws.readyState === WebSocket.OPEN) ws.send(''); // an empty text frame ends the stream
    ws.close();
  };

  ws.on('open', () => {
    if (closed) return;
    ws.send(
      JSON.stringify({
        model: MODEL,
        audio_format: 'pcm_s16le',
        sample_rate: INPUT_SAMPLE_RATE,
        num_channels: 1,
        language_hints: options.languages,
        enable_language_identification: true,
        enable_endpoint_detection: true,
        endpoint_latency_adjustment_level: ENDPOINT_LATENCY_LEVEL,
        max_endpoint_delay_ms: MAX_ENDPOINT_DELAY_MS,
        context: {
          general: [
            { key: 'domain', value: 'Work meeting' },
            { key: 'topic', value: 'Spoken request to a voice assistant called Cora' },
          ],
          terms: options.terms,
        },
      }),
    );
    for (const pcm of waiting) sendAudio(pcm);
    waiting = [];
  });

  ws.on('message', (data) => {
    if (closed) return;
    const message = JSON.parse(data.toString()) as SttMessage;
    if (message.error_type) {
      fail(new Error(`Soniox speech-to-text: ${message.error_type}: ${message.error_message}`));
      return;
    }
    const pending: Token[] = [];
    for (const token of message.tokens ?? []) {
      if (token.text === '<end>') {
        const segment = toSegment(final, (sentSamples / INPUT_SAMPLE_RATE) * 1_000);
        final = [];
        callbacks.onSegment(segment);
        if (closed) return; // the listener may have closed us
      } else if (token.is_final) {
        final.push(token);
      } else {
        pending.push(token);
      }
    }
    callbacks.onPartial(join([...final, ...pending]));
  });

  ws.on('error', (error) => fail(new Error(`Soniox speech-to-text: ${error.message}`)));
  ws.on('close', (code, reason) => fail(new Error(`Soniox speech-to-text closed the connection (${code} ${reason.toString()})`)));

  return {
    send(pcm) {
      if (closed) return;
      if (ws.readyState === WebSocket.OPEN) sendAudio(pcm);
      else waiting.push(pcm);
    },
    close,
  };
}

function join(tokens: readonly Token[]): string {
  return tokens
    .map((token) => token.text)
    .join('')
    .trim();
}

function toSegment(tokens: readonly Token[], sentMs: number): Segment {
  const charactersByLanguage = new Map<string, number>();
  for (const { language, text } of tokens) {
    if (language) charactersByLanguage.set(language, (charactersByLanguage.get(language) ?? 0) + text.trim().length);
  }
  const [language = 'tr'] = [...charactersByLanguage].sort((a, b) => b[1] - a[1])[0] ?? [];
  const endMs = tokens.at(-1)?.end_ms ?? sentMs;
  return { text: join(tokens), language, endMs, endpointDelayMs: Math.max(0, sentMs - endMs) };
}
