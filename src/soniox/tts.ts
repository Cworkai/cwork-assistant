import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { OUTPUT_SAMPLE_RATE } from '../audio/types.js';

export const TTS_URL = 'wss://tts-rt.soniox.com/tts-websocket';
const MODEL = 'tts-rt-v2';

export interface Voice {
  /** Opens the connection early, so the next `speak` starts sooner. */
  prepare(): void;
  /** Calls `onAudio` as speech arrives and resolves once all of it has. Aborting `signal` stops it early. */
  speak(text: string, language: string, onAudio: (pcm: Int16Array) => void, signal?: AbortSignal): Promise<void>;
}

export interface VoiceOptions {
  apiKey: string;
  voice: string;
  url?: string;
}

interface TtsMessage {
  audio?: string;
  terminated?: boolean;
  error_type?: string;
  error_message?: string;
}

export class SonioxVoice implements Voice {
  private ready: WebSocket | null = null;

  constructor(private readonly options: VoiceOptions) {}

  prepare(): void {
    if (this.ready && this.ready.readyState <= WebSocket.OPEN) return;
    const ws = new WebSocket(this.options.url ?? TTS_URL, { headers: { Authorization: `Bearer ${this.options.apiKey}` } });
    ws.on('error', () => {}); // speak() reports it if the connection is still needed
    this.ready = ws;
  }

  async speak(text: string, language: string, onAudio: (pcm: Int16Array) => void, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    this.prepare();
    const ws = this.ready as WebSocket;
    this.ready = null; // one connection per reply keeps interruption simple: just close it

    await new Promise<void>((resolve, reject) => {
      const stream_id = randomUUID();
      let leftover: Buffer = Buffer.alloc(0);

      const start = (): void => {
        ws.send(
          JSON.stringify({
            stream_id,
            model: MODEL,
            language,
            voice: this.options.voice,
            audio_format: 'pcm_s16le',
            sample_rate: OUTPUT_SAMPLE_RATE,
          }),
        );
        ws.send(JSON.stringify({ stream_id, text: pronounceable(text, language), text_end: true }));
      };

      ws.on('message', (data) => {
        if (signal?.aborted) return;
        const message = JSON.parse(data.toString()) as TtsMessage;
        if (message.error_type) {
          reject(new Error(`Soniox text-to-speech: ${message.error_type}: ${message.error_message}`));
        } else if (message.audio) {
          const bytes = Buffer.concat([leftover, Buffer.from(message.audio, 'base64')]);
          const usable = bytes.length - (bytes.length % 2); // a chunk can end halfway through a sample
          leftover = bytes.subarray(usable);
          onAudio(new Int16Array(new Uint8Array(bytes.subarray(0, usable)).buffer));
        } else if (message.terminated) {
          resolve();
        }
      });
      ws.on('error', (error) => reject(new Error(`Soniox text-to-speech: ${error.message}`)));
      ws.on('close', (code) => reject(new Error(`Soniox text-to-speech closed the connection (${code})`)));
      signal?.addEventListener('abort', () => resolve(), { once: true });

      if (ws.readyState === WebSocket.OPEN) start();
      else if (ws.readyState === WebSocket.CONNECTING) ws.once('open', start);
      else reject(new Error('Soniox text-to-speech: could not connect'));
    }).finally(() => ws.close());
  }
}

/** A Turkish voice would read "Cora" as "Jora", because Turkish "c" sounds like English "j". */
export function pronounceable(text: string, language: string): string {
  return language === 'tr' ? text.replace(/\bCora\b/g, 'Kora') : text;
}
