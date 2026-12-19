import { FROG_BODY, FROG_EYES, FROG_WAVES } from '@/lib/frog-paths';
import { base64Ascii } from '@/lib/ink-render';

/** Number of eye sets an agent can pick from (indexes 0 to `FROG_EYE_COUNT - 1`). */
export const FROG_EYE_COUNT = FROG_EYES.length;

/** Accent colors an agent can pick from. The keys match the backend (`AGENT_COLORS`). */
export const AGENT_COLORS = {
  blue: '#0A84FF',
  purple: '#A855C8',
  green: '#2BAA50',
  amber: '#D4870F',
  red: '#D6325A',
  sky: '#55A9D3',
} as const;

export type AgentColor = keyof typeof AGENT_COLORS;

export const AGENT_COLOR_KEYS = Object.keys(AGENT_COLORS) as AgentColor[];

export function isAgentColor(value: string): value is AgentColor {
  return value in AGENT_COLORS;
}

/** What the backend sends about a chat peer that is an AI agent. */
export type AgentAppearance = {
  name: string;
  color: AgentColor;
  eyes: number;
};

// The frog is 750 wide and 490 tall in the 1000-unit art; this square box centres it in a circle.
const VIEW_BOX = '43.5 78.5 860 860';
// Zoomed in on the eyes, so the eye sets are easy to tell apart in the picker.
const FACE_VIEW_BOX = '330 280 480 240';

const cache = new Map<string, string>();

/**
 * The frog mark as an SVG `data:` URI: the body with the chosen eye set cut out, and the waves,
 * all in one `ink` color (a `#rrggbb` value). Eyes outside the known range fall back to set 0.
 * `view` 'face' crops to the eyes (a 2:1 image) instead of the whole frog (square).
 */
export function frogUri(eyes: number, ink: string, view: 'frog' | 'face' = 'frog'): string {
  const index = Number.isInteger(eyes) && eyes >= 0 && eyes < FROG_EYE_COUNT ? eyes : 0;
  const key = `${view}:${index}:${ink}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view === 'face' ? FACE_VIEW_BOX : VIEW_BOX}">` +
    `<path fill="${ink}" fill-rule="evenodd" d="${FROG_BODY} ${FROG_EYES[index]}"/>` +
    `<path fill="${ink}" d="${FROG_WAVES}"/></svg>`;
  const uri = `data:image/svg+xml;base64,${base64Ascii(svg)}`;
  cache.set(key, uri);
  return uri;
}
