/**
 * Renders the chat chimes from `src/lib/chat-chime.ts` into the WAV files that iOS/Android play.
 * Run from `siso-client` after changing the chime: `bun scripts/generate-chimes.mjs`
 * (Bun, not Node: it imports the TypeScript source directly).
 * (Web renders the same function at runtime, so it needs no files.)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderChime } from '../src/lib/chat-chime.ts';

const SAMPLE_RATE = 44_100;
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'sounds');

/** 16-bit PCM mono WAV. */
/** @param {Float32Array} samples */
function toWav(samples) {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  samples.forEach((value, i) => {
    const clamped = Math.max(-1, Math.min(1, value));
    view.setInt16(44 + i * 2, Math.round(clamped * 0x7fff), true);
  });
  return new Uint8Array(buffer);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const kind of /** @type {const} */ (['send', 'receive'])) {
  const file = join(OUT_DIR, `chat-${kind}.wav`);
  const samples = renderChime(kind, SAMPLE_RATE);
  writeFileSync(file, toWav(samples));
  console.log(`${file}: ${((samples.length / SAMPLE_RATE) * 1000).toFixed(0)} ms`);
}
