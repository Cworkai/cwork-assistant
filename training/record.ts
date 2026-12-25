import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Microphone } from '../src/audio/mic.js';
import { parseWav } from '../src/audio/wav.js';
import { PHRASES } from './phrases.js';
import { folderName, importRecording, RecordingSession } from './session.js';

const RECORDINGS = path.resolve('recordings');

const USAGE = `Record someone saying "Hey Cora":     pnpm record "Ayşe"
Use a voice memo they sent instead:   pnpm record "Ayşe" --file memo.m4a`;

/** Reads any audio file macOS understands (m4a, mp3, wav, caf) in the format Cora hears. */
function readAudio(file: string): Int16Array {
  if (process.platform !== 'darwin') throw new Error('--file only works on a Mac. Send the memo to someone who has one.');
  const temporary = mkdtempSync(path.join(tmpdir(), 'cora-'));
  try {
    const wav = path.join(temporary, 'audio.wav');
    try {
      execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path.resolve(file), wav], { stdio: 'pipe' });
    } catch {
      throw new Error(`Could not read ${file}. Use an m4a, mp3 or wav file. WhatsApp voice messages (.ogg, .opus) need converting first.`);
    }
    return parseWav(readFileSync(wav));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function summary(): string {
  const count = (person: string, kind: string): number => {
    try {
      return readdirSync(path.join(RECORDINGS, person, kind)).filter((file) => file.endsWith('.wav')).length;
    } catch {
      return 0;
    }
  };
  if (!existsSync(RECORDINGS)) return '  nothing yet';
  const people = readdirSync(RECORDINGS, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  return people
    .map(({ name }) => `  ${name.padEnd(20)} ${count(name, 'wake') + count(name, 'request')} "Hey Cora", ${count(name, 'other')} other`)
    .join('\n');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { file: { type: 'string' } } });
  const person = positionals.join(' ');
  if (!person) throw new Error(USAGE);
  const dir = path.join(RECORDINGS, folderName(person));

  if (values.file) {
    const name = `memo-${folderName(path.parse(values.file).name)}`;
    const { saved, skipped } = importRecording(readAudio(values.file), dir, name);
    if (saved === 0) throw new Error('No "Hey Cora" found in that file. Is there a pause between each one?');
    console.log(`Saved ${saved} recordings${skipped ? `, skipped ${skipped} that were too long or too loud` : ''}.`);
  } else {
    const source = new Microphone(Number(process.env.MIC_DEVICE?.trim() || -1));
    const session = new RecordingSession({ dir, phrases: PHRASES, source, print: console.log });
    if (session.finished) {
      console.log(`${person} is already done. To start over, delete ${dir}`);
      return;
    }
    console.log(`Hi ${person}! Say each phrase when it appears; it's saved on its own. This takes about 3 minutes.`);
    console.log('Said it wrong? Press Enter to redo the last one. Ctrl+C stops, and you can continue later.\n');
    const keyboard = createInterface({ input: process.stdin });
    keyboard.on('line', () => session.redo());
    process.once('SIGINT', () => source.stop());
    await session.run();
    keyboard.close();
    console.log(session.finished ? '\nAll done, thank you!' : '\nStopped. Run the same command to continue.');
  }
  console.log(`\nRecorded so far:\n${summary()}`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
