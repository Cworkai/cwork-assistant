import type { Agent } from './agent.js';
import { chime } from './audio/chime.js';
import { INPUT_SAMPLE_RATE, type AudioSink } from './audio/types.js';
import { findCommand, stripName } from './command.js';
import type { Segment, Transcriber, TranscriberCallbacks } from './soniox/stt.js';
import type { Voice } from './soniox/tts.js';

/** Audio from just before the wake word fired, so a request said in one breath isn't cut off. */
const PRE_ROLL_SECONDS = 2;
/** The wake word ends at most this long before it's detected. Anything that ended earlier was said before it. */
const DETECTION_DELAY_MS = 600;
/** She goes back to sleep after this long without hearing a word. */
const SILENCE_TIMEOUT_MS = 8_000;

const ACKNOWLEDGEMENTS: Record<string, string> = { tr: 'Tamam, bakıyorum.', en: 'Okay, on it.' };
const APOLOGIES: Record<string, string> = {
  tr: 'Üzgünüm, bir sorun çıktı, yapamadım.',
  en: 'Sorry, something went wrong and I couldn’t do that.',
};

export type Trigger = 'wake-word' | 'manual';

export interface CoraEvents {
  listening(trigger: Trigger): void;
  partial(text: string): void;
  /** She woke up, but nobody said her name. */
  falseAlarm(text: string): void;
  nothingSaid(): void;
  command(text: string, segment: Segment): void;
  reply(text: string, timing: { thinkingMs: number }): void;
  speaking(timing: { sinceCommandMs: number }): void;
  error(error: Error): void;
}

export interface CoraOptions {
  openTranscriber(callbacks: TranscriberCallbacks): Transcriber;
  voice: Voice;
  agent: Agent;
  speaker: AudioSink;
  events: CoraEvents;
  silenceTimeoutMs?: number;
}

interface Listening {
  trigger: Trigger;
  /** How much audio from before she woke up was sent. */
  preRollMs: number;
  transcriber: Transcriber;
  timeout: NodeJS.Timeout;
}

/** Sleeps until called, listens to one request, does it, and says the answer. Calling her again interrupts her. */
export class Cora {
  private readonly recent: Int16Array[] = [];
  private listening: Listening | null = null;
  /** Aborted when she's interrupted, which stops her talking but not the work she's doing. */
  private speech = new AbortController();
  private readonly phrases = new Map<string, Int16Array[]>();
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly options: CoraOptions) {}

  /** Records the acknowledgements ahead of time, so they can play instantly. */
  async warmUp(): Promise<void> {
    await Promise.all(
      Object.entries(ACKNOWLEDGEMENTS).map(async ([language, text]) => {
        const audio: Int16Array[] = [];
        await this.options.voice.speak(text, language, (pcm) => audio.push(pcm));
        this.phrases.set(language, audio);
      }),
    );
  }

  hear(frame: Int16Array): void {
    this.recent.push(frame);
    const maxFrames = Math.ceil((PRE_ROLL_SECONDS * INPUT_SAMPLE_RATE) / frame.length);
    if (this.recent.length > maxFrames) this.recent.shift();
    this.listening?.transcriber.send(frame);
  }

  wake(trigger: Trigger): void {
    if (this.listening) return;
    this.speech.abort();
    this.speech = new AbortController();
    const { speaker, voice, events } = this.options;
    speaker.stop();
    speaker.play(chime());
    voice.prepare();

    const transcriber = this.options.openTranscriber({
      onPartial: (text) => {
        if (text) this.listening?.timeout.refresh();
        events.partial(text);
      },
      onSegment: (segment) => this.onSegment(segment),
      onError: (error) => {
        this.stopListening();
        events.error(error);
      },
    });
    const timeout = setTimeout(() => {
      this.stopListening();
      events.nothingSaid();
    }, this.options.silenceTimeoutMs ?? SILENCE_TIMEOUT_MS);
    const preRoll = trigger === 'wake-word' ? this.recent : [];
    const preRollMs = (preRoll.reduce((samples, frame) => samples + frame.length, 0) / INPUT_SAMPLE_RATE) * 1_000;
    this.listening = { trigger, preRollMs, transcriber, timeout };
    for (const frame of preRoll) transcriber.send(frame);
    events.listening(trigger);
  }

  /** Resolves once every request so far has been handled. */
  async settled(): Promise<void> {
    await Promise.all(this.running);
  }

  private onSegment(segment: Segment): void {
    const { listening } = this;
    if (!listening) return;
    let command: string;
    if (listening.trigger === 'wake-word') {
      const found = findCommand(segment.text);
      if (!found.named) {
        if (segment.endMs < listening.preRollMs - DETECTION_DELAY_MS) return; // the end of an earlier sentence
        this.stopListening();
        this.options.events.falseAlarm(segment.text);
        return;
      }
      command = found.command;
      listening.trigger = 'manual'; // her name has been heard, so the next segment doesn't need it
    } else {
      command = stripName(segment.text);
    }
    if (!command) return; // just "Hey Cora" so far; the request comes next

    this.stopListening();
    const job = this.run(command, segment, this.speech.signal).finally(() => this.running.delete(job));
    this.running.add(job);
  }

  private stopListening(): void {
    if (!this.listening) return;
    clearTimeout(this.listening.timeout);
    this.listening.transcriber.close();
    this.listening = null;
  }

  private async run(command: string, segment: Segment, interrupted: AbortSignal): Promise<void> {
    const { agent, events, speaker } = this.options;
    const language = segment.language in ACKNOWLEDGEMENTS ? segment.language : 'tr';
    const startedAt = performance.now();
    events.command(command, segment);
    for (const pcm of this.phrases.get(language) ?? []) speaker.play(pcm);

    let reply: string;
    try {
      reply = await agent.handle(command, language);
      events.reply(reply, { thinkingMs: performance.now() - startedAt });
    } catch (error) {
      events.error(toError(error));
      reply = APOLOGIES[language] as string;
    }

    let speaking = false;
    try {
      await this.options.voice.speak(
        reply,
        language,
        (pcm) => {
          if (interrupted.aborted) return;
          if (!speaking) events.speaking({ sinceCommandMs: performance.now() - startedAt });
          speaking = true;
          speaker.play(pcm);
        },
        interrupted,
      );
    } catch (error) {
      events.error(toError(error));
    }
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
