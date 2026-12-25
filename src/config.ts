import 'dotenv/config';
import path from 'node:path';
import type { Effort } from './agent.js';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high'];

export const MODEL_DIR = path.resolve('models');

export interface Config {
  sonioxApiKey: string;
  linearApiKey: string;
  linearTeam: string | undefined;
  model: string;
  effort: Effort;
  voice: string;
  languages: string[];
  terms: string[];
  wakeModel: string | undefined;
  wakeThreshold: number;
  micDevice: number;
  speakerDevice: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const read = (name: string): string | undefined => env[name]?.trim() || undefined;
  const list = (name: string, fallback: string): string[] =>
    (read(name) ?? fallback)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  const number = (name: string, fallback: number): number => {
    const value = Number(read(name) ?? fallback);
    if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
    return value;
  };

  const sonioxApiKey = read('SONIOX_API_KEY');
  const linearApiKey = read('LINEAR_API_KEY');
  if (!sonioxApiKey || !linearApiKey) {
    const missing = [!sonioxApiKey && 'SONIOX_API_KEY', !linearApiKey && 'LINEAR_API_KEY'].filter(Boolean).join(' and ');
    throw new Error(`${missing} missing. Copy .env.example to .env and fill it in.`);
  }
  const effort = (read('CORA_EFFORT') ?? 'low') as Effort;
  if (!EFFORTS.includes(effort)) throw new Error(`CORA_EFFORT must be one of: ${EFFORTS.join(', ')}`);

  return {
    sonioxApiKey,
    linearApiKey,
    linearTeam: read('LINEAR_TEAM'),
    model: read('CORA_MODEL') ?? 'claude-opus-5-6',
    effort,
    voice: read('SONIOX_VOICE') ?? 'Adrian',
    languages: list('CORA_LANGUAGES', 'tr,en'),
    terms: list('CORA_TERMS', ''),
    wakeModel: read('WAKE_MODEL'),
    wakeThreshold: number('WAKE_THRESHOLD', 0.5),
    micDevice: number('MIC_DEVICE', -1),
    speakerDevice: number('SPEAKER_DEVICE', -1),
  };
}
