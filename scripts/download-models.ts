import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MODEL_DIR } from '../src/config.js';

/** The two openWakeWord models that every wake word model builds on. The "Hey Cora" model itself is trained separately. */
const RELEASE = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1';
const FILES = ['melspectrogram.onnx', 'embedding_model.onnx'];

await mkdir(MODEL_DIR, { recursive: true });
for (const file of FILES) {
  const target = path.join(MODEL_DIR, file);
  if (await stat(target).catch(() => null)) {
    console.log(`${file} is already there`);
    continue;
  }
  const response = await fetch(`${RELEASE}/${file}`);
  if (!response.ok) throw new Error(`Could not download ${file}: HTTP ${response.status}`);
  await writeFile(target, Buffer.from(await response.arrayBuffer()));
  console.log(`Downloaded ${file}`);
}
