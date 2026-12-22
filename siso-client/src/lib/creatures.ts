import { ANGRY_FRAMES } from '@/lib/creature-packs/angry';
import { CONFUSED_FRAMES } from '@/lib/creature-packs/confused';
import { HAPPY_FRAMES } from '@/lib/creature-packs/happy';
import { LOVE_FRAMES } from '@/lib/creature-packs/love';
import { SAD_FRAMES } from '@/lib/creature-packs/sad';
import { SURPRISED_FRAMES } from '@/lib/creature-packs/surprised';
import { base64Ascii, safeColor } from '@/lib/ink-render';

type CreaturePack = {
  frames: readonly string[];
  /** The most expressive frame: held longer, and shown alone when motion is reduced. */
  peak: number;
};

/** One animation pack per mood, from the rows of `assets/expressive-creatures.svg`. */
export const CREATURE_PACKS = {
  happy: { frames: HAPPY_FRAMES, peak: 3 },
  sad: { frames: SAD_FRAMES, peak: 3 },
  confused: { frames: CONFUSED_FRAMES, peak: 3 },
  angry: { frames: ANGRY_FRAMES, peak: 3 },
  surprised: { frames: SURPRISED_FRAMES, peak: 3 },
  love: { frames: LOVE_FRAMES, peak: 5 },
} as const satisfies Record<string, CreaturePack>;

export type CreatureMood = keyof typeof CREATURE_PACKS;

// Frames share an origin at the centre of the waterline; this box also fits the marks above it.
const VIEW_BOX = '-37 -47 74 68';
export const CREATURE_ASPECT_RATIO = 74 / 68;

const cache = new Map<string, readonly string[]>();

/** Every frame of a mood as an SVG `data:` URI, in the given `#rrggbb` colors. */
export function creatureFrameUris(mood: CreatureMood, ink: string, eye: string): readonly string[] {
  const key = `${mood}:${ink}:${eye}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const uris = CREATURE_PACKS[mood].frames.map((frame) => {
    const markup = frame.replaceAll('{ink}', safeColor(ink)).replaceAll('{eye}', safeColor(eye));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW_BOX}" fill="none">${markup}</svg>`;
    return `data:image/svg+xml;base64,${base64Ascii(svg)}`;
  });
  cache.set(key, uris);
  return uris;
}
