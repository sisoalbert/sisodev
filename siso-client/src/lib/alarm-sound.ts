/**
 * The alarm sound: a two-tone beep that repeats until the alarm is stopped.
 *
 * The phone's system plays it, so it has to be a file in the native app:
 * `assets/sounds/alarm.wav`, listed under `sounds` in app.json. After changing anything here, run
 * `bun scripts/generate-chimes.mjs` in `siso-client`; phones need a new build to get it.
 */

/** Beeps need no more, and it halves the file. */
export const ALARM_SAMPLE_RATE = 22_050;

/** One round: four quick beeps, then a pause. */
const ROUND_S = 1.2;
/** Whole rounds, so looping it has no seam. iOS refuses alert sounds of 30 seconds or more. */
const ROUNDS = 8;
const BEEP_S = 0.12;
const BEEP_GAP_S = 0.05;
/** Hz: A5 and D6, high enough for a phone speaker. */
const BEEPS = [880, 1174.7, 880, 1174.7];
/** Fades each beep in and out, which would click otherwise. */
const FADE_S = 0.006;
const PEAK = 0.9;

/** Mono samples from -1 to 1. */
export function renderAlarm(sampleRate: number): Float32Array {
  const roundLength = Math.round(ROUND_S * sampleRate);
  const samples = new Float32Array(roundLength * ROUNDS);
  const beepLength = Math.round(BEEP_S * sampleRate);

  BEEPS.forEach((frequency, index) => {
    const offset = Math.round(index * (BEEP_S + BEEP_GAP_S) * sampleRate);
    for (let i = 0; i < beepLength; i += 1) {
      const t = i / sampleRate;
      const fade = Math.min(1, t / FADE_S, (BEEP_S - t) / FADE_S);
      // The third harmonic makes it cut through like a clock instead of humming.
      const wave =
        0.75 * Math.sin(2 * Math.PI * frequency * t) +
        0.25 * Math.sin(6 * Math.PI * frequency * t);
      for (let round = 0; round < ROUNDS; round += 1) {
        samples[round * roundLength + offset + i] = wave * fade * PEAK;
      }
    }
  });
  return samples;
}
