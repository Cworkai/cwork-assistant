import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { PvRecorder } from '@picovoice/pvrecorder-node';
import { PvSpeaker } from '@picovoice/pvspeaker-node';
import { createAgent } from './agent.js';
import { Microphone } from './audio/mic.js';
import { Speaker } from './audio/speaker.js';
import type { AudioSource } from './audio/types.js';
import { Recording } from './audio/wav.js';
import { loadConfig, MODEL_DIR, type Config } from './config.js';
import { Cora, type CoraEvents } from './cora.js';
import { Linear, type LinearTeam } from './linear.js';
import { openTranscriber } from './soniox/stt.js';
import { SonioxVoice } from './soniox/tts.js';
import { OpenWakeWordEngine } from './wakeword/openwakeword.js';

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}s`;

const events: CoraEvents = {
  listening: (trigger) => console.log(`\n● Listening${trigger === 'wake-word' ? ' (heard the wake word)' : ''}`),
  partial: (text) => {
    if (text && process.stdout.isTTY) process.stdout.write(`\r\x1b[K  ${text.slice(-(process.stdout.columns - 4))}`);
  },
  falseAlarm: (text) => printLine(`✗ False alarm, nobody said "Cora": "${text}"`),
  nothingSaid: () => printLine('✗ Heard no request, going back to sleep'),
  command: (text, { language, endpointDelayMs }) =>
    printLine(`You:  ${text}  [${language}, understood ${seconds(endpointDelayMs)} after you stopped]`),
  reply: (text, { thinkingMs }) => console.log(`Cora: ${text}  [${seconds(thinkingMs)}]`),
  speaking: ({ sinceCommandMs }) => console.log(`      Answer started ${seconds(sinceCommandMs)} after the request was understood`),
  error: (error) => printLine(`! ${error.message}`),
};

function printLine(text: string): void {
  console.log(`${process.stdout.isTTY ? '\r\x1b[K' : ''}${text}`);
}

function pickTeam(teams: readonly LinearTeam[], wanted: string | undefined): LinearTeam {
  const team = wanted ? teams.find((t) => t.key.toLowerCase() === wanted.toLowerCase()) : teams.length === 1 ? teams[0] : undefined;
  if (team) return team;
  const available = teams.map((t) => `${t.key} (${t.name})`).join(', ');
  throw new Error(`${wanted ? `There is no Linear team "${wanted}"` : 'Set LINEAR_TEAM in .env'}. Teams: ${available}`);
}

async function loadWakeWord({ wakeModel, wakeThreshold }: Config): Promise<OpenWakeWordEngine | null> {
  if (!wakeModel) return null;
  return OpenWakeWordEngine.load({
    melspectrogramModelPath: path.join(MODEL_DIR, 'melspectrogram.onnx'),
    embeddingModelPath: path.join(MODEL_DIR, 'embedding_model.onnx'),
    wakeModelPath: path.resolve(wakeModel),
    threshold: wakeThreshold,
    patienceFrames: 1,
    debounceMs: 1_500,
    threads: 1,
  });
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({ options: { wav: { type: 'string' }, 'list-devices': { type: 'boolean' } } });
  if (args['list-devices']) {
    console.log('Microphones (MIC_DEVICE):', PvRecorder.getAvailableDevices());
    console.log('Speakers (SPEAKER_DEVICE):', PvSpeaker.getAvailableDevices());
    return;
  }

  const config = loadConfig();
  const linear = new Linear(config.linearApiKey);
  const claude = new Anthropic();
  const [{ teams, users }, wakeWord] = await Promise.all([
    linear.directory(),
    loadWakeWord(config),
    claude.models.retrieve(config.model), // free, and finds a missing key or a wrong model name before anyone is talking
  ]);
  const speaker = new Speaker(config.speakerDevice);
  const cora = new Cora({
    openTranscriber: (callbacks) =>
      openTranscriber(
        {
          apiKey: config.sonioxApiKey,
          languages: config.languages,
          terms: ['Cora', 'Cwork', 'Linear', ...users.map((user) => user.name), ...config.terms],
        },
        callbacks,
      ),
    voice: new SonioxVoice({ apiKey: config.sonioxApiKey, voice: config.voice }),
    agent: createAgent({
      client: claude,
      model: config.model,
      effort: config.effort,
      tracker: linear,
      teams,
      users,
      defaultTeam: pickTeam(teams, config.linearTeam),
      onIssueSaved: (issue, change) => console.log(`      ${issue.identifier} ${change}: ${issue.url}`),
    }),
    speaker,
    events,
  });
  await cora.warmUp();

  const detector = wakeWord?.create(() => cora.wake('wake-word'));
  const source: AudioSource = args.wav ? await Recording.open(args.wav) : new Microphone(config.micDevice);
  const keyboard = args.wav ? null : createInterface({ input: process.stdin });
  keyboard?.on('line', () => cora.wake('manual'));
  process.once('SIGINT', () => source.stop());

  if (args.wav) {
    console.log(`Playing ${args.wav} to Cora`);
    if (!detector) cora.wake('manual'); // without a wake word model, the whole recording is one request
  } else {
    console.log(`Ready. ${detector ? 'Say the wake word or press' : 'Press'} Enter and talk. Press it again to interrupt. Ctrl+C quits.`);
  }

  await source.run((frame) => {
    detector?.process(frame);
    cora.hear(frame);
  });

  keyboard?.close();
  await cora.settled();
  await speaker.finished();
  detector?.release();
  await wakeWord?.release();
  speaker.release();
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
