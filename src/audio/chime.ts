import { OUTPUT_SAMPLE_RATE } from './types.js';

/** Two short rising notes that mean "I'm listening". */
export function chime(): Int16Array {
  const notes = [660, 880];
  const noteLength = Math.round(OUTPUT_SAMPLE_RATE * 0.07);
  const pcm = new Int16Array(noteLength * notes.length);
  notes.forEach((frequency, n) => {
    for (let i = 0; i < noteLength; i++) {
      const fade = Math.sin((Math.PI * i) / noteLength); // no clicks at the edges
      pcm[n * noteLength + i] = Math.sin((2 * Math.PI * frequency * i) / OUTPUT_SAMPLE_RATE) * fade * 6_000;
    }
  });
  return pcm;
}
