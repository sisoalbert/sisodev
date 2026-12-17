// Post-processes `expo export -p web` output. A custom `src/app/+html.tsx` stops
// Expo SDK 58 from injecting the JS bundles, so the viewport is patched here instead.
// Locking zoom stops iOS Safari from zooming into focused inputs and panning sideways;
// `viewport-fit=cover` makes env(safe-area-inset-*) non-zero for the tab bar.
// It also links the web app manifest and Home Screen icon: iPhone and iPad only allow Web Push
// for sites added to the Home Screen (docs/notifications.md).
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const viewport =
  '<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content"/>' +
  '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)"/>' +
  '<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)"/>' +
  '<link rel="manifest" href="/manifest.webmanifest"/>' +
  '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"/>' +
  '<meta name="apple-mobile-web-app-capable" content="yes"/>' +
  '<meta name="apple-mobile-web-app-title" content="Siso"/>';

function* htmlFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* htmlFiles(path);
    else if (name.endsWith('.html')) yield path;
  }
}

let patched = 0;
for (const file of htmlFiles(dist)) {
  const html = readFileSync(file, 'utf8');
  const next = html.replace(/<meta name="viewport"[^>]*>/, viewport);
  if (next === html) throw new Error(`No viewport meta found in ${file}`);
  writeFileSync(file, next);
  patched++;
}
console.log(`patch-web-html: patched ${patched} file(s) in ${dist}`);
