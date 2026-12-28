import { base64Ascii } from '@/lib/ink-render';

const cache = new Map<string, string>();
/** Enough for every piece of furniture and a few room sizes; a resize must not grow it forever. */
const MAX_CACHED = 60;

/** ASCII SVG markup as a `data:` URI, for `expo-image` (there is no native SVG library). */
export function svgUri(svg: string): string {
  const cached = cache.get(svg);
  if (cached) return cached;
  if (cache.size >= MAX_CACHED) cache.clear();
  const uri = `data:image/svg+xml;base64,${base64Ascii(svg)}`;
  cache.set(svg, uri);
  return uri;
}
