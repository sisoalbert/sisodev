/**
 * The chat chime: two soft sine notes, shared by both platforms so they sound the same.
 *
 * Web renders `renderChime` straight into a Web Audio buffer. iOS/Android play the WAV files in
 * `assets/sounds/`, which `scripts/generate-chimes.mjs` renders from this same function:
 * after changing anything here, run `bun scripts/generate-chimes.mjs` in `siso-client`.
 */

export type ChimeKind = 'send' | 'receive';

/**
 * Total chime length in seconds. Change this one value to make the chime longer or shorter: the
 * notes scale with it. Below ~60 ms the notes blur into a click (a 5 ms sound is only a click).
 */
export const CHIME_DURATION_S = 0.12;

/** Peak level of the rendered samples (0–1). Kept low so the chime stays subtle. */
export const CHIME_PEAK = 0.32;

type ChimeNote = {
  /** Hz. */
  frequency: number;
  /** Start, as a fraction of `CHIME_DURATION_S`. */
  start: number;
  /** Length, as a fraction of `CHIME_DURATION_S`. */
  length: number;
};

// Send rises (C6 → G6); receive falls (E6 → B5) and sits a little lower, so the two are easy to tell
// apart. The second note overlaps the first's tail for a single, soft "ding-ding".
const CHIMES: Record<ChimeKind, ChimeNote[]> = {
  send: [
    { frequency: 1046.5, start: 0, length: 0.55 },
    { frequency: 1568, start: 0.4, length: 0.6 },
  ],
  receive: [
    { frequency: 1318.5, start: 0, length: 0.55 },
    { frequency: 987.8, start: 0.4, length: 0.6 },
  ],
};

const ATTACK_S = 0.004;
// Each note decays exponentially to about -60 dB by its end.
const DECAY_TO = 0.001;

/** Renders one chime as mono float samples in [-1, 1]. */
export function renderChime(kind: ChimeKind, sampleRate: number): Float32Array<ArrayBuffer> {
  const total = Math.max(1, Math.round(CHIME_DURATION_S * sampleRate));
  const samples = new Float32Array(total);

  for (const note of CHIMES[kind]) {
    const start = Math.round(note.start * CHIME_DURATION_S * sampleRate);
    const length = Math.min(total - start, Math.round(note.length * CHIME_DURATION_S * sampleRate));
    const attack = Math.max(1, Math.round(ATTACK_S * sampleRate));
    const decayRate = Math.log(DECAY_TO) / Math.max(1, length - attack);

    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      const envelope = i < attack ? i / attack : Math.exp(decayRate * (i - attack));
      // A faint octave overtone keeps the sine from sounding like a test tone.
      const wave =
        Math.sin(2 * Math.PI * note.frequency * t) +
        0.12 * Math.sin(4 * Math.PI * note.frequency * t);
      samples[start + i] += wave * envelope;
    }
  }

  let peak = 0;
  for (const value of samples) {
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak > 0) {
    const scale = CHIME_PEAK / peak;
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] *= scale;
    }
  }
  return samples;
}
