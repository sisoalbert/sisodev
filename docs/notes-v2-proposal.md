# Notes v2 proposal: rich text + S Pen ink + files

Status: **Phase 1 done and deployed** (2026-12-15, see §6); Phase 2 is in progress (branch `feat/notes-phase-2`); Phase 3 is planned. `docs/notes.md` describes what exists now.

Goal: a Samsung Notes–style editor where typed text is real rich text (headings, bold, lists, links), the S Pen and Apple Pencil can write anywhere with pressure, handwriting becomes searchable text, and images and PDFs live inside notes.

## 1. Short answer

**Don't make drawing a separate image document, and don't make it only an overlay.** Use three kinds of ink, all stored as the same vector strokes:

| Ink kind | What it is | When the user gets it |
| :--- | :--- | :--- |
| **Page ink** (overlay) | Strokes on a transparent layer over the page, like today's `canvas_v1` and Samsung Notes | Pen tool on a page: circle a word, write in the margin, underline |
| **Sketch blocks** (inline) | A box *inside the text flow* that holds strokes. In the Markdown it is an image line `![sketch](siso-ink://<id>)`; the strokes stay vector in the note document. On screen the page is split at those lines into text segments and live sketch views (see §8, the editor itself cannot show a full-width image) | "Insert sketch" from the `+` menu, or the pen used in an empty gap between paragraphs |
| **Page backgrounds** | An imported PDF page or photo drawn under the page | "Import PDF" / "Insert image as page" |

Your "draw, then add it as an image" idea is the sketch block, with one change that makes it much better: the image is only a **rendered view** of the vector strokes. Tapping it reopens the strokes for editing; the PNG is regenerated. Text stays pure Markdown, so the preview, search, AI summary and export keep working on a plain string.

On top of the strokes, a **smart ink** layer (all optional, added in phases): handwriting → text, shape auto-fix, straighten handwriting, lasso, highlighter, pressure-shaped lines.

## 2. Libraries: what each is for

| Need | Pick | Why / caveats |
| :--- | :--- | :--- |
| Rich text editor | **`react-native-enriched-markdown`** (Software Mansion) `EnrichedMarkdownTextInput` | Native editor on iOS, Android and web, outputs **Markdown** (`onChangeMarkdown`), ref API `toggleBold`, `toggleHeading(n)`, `toggleOrderedList`, `insertLink`, `insertImage(url)`, … Expo's own rich-text guide recommends it. Needs a dev build (native), New Architecture, RN 0.83+ (we're on 0.88.2). **Editor gaps**: no task lists, code, tables, highlight or super/subscript in the *input* (the read-only `EnrichedMarkdownText` renders all of these). Highlight comes from the highlighter pen instead. Its postinstall downloads native assets, so CI/EAS need network. |
| Rich text alternative | `react-native-enriched-html` (same team, HTML output) | Only if we need formats the Markdown editor lacks. Markdown is the better canonical format for us (preview, AI summary, search, export). |
| Ink rendering (native) | **`react-native-skia`** (v3) | GPU paths and `Picture` recording, fast with thousands of strokes, can snapshot to an image for sketch-block thumbnails and page previews. Replaces the expo-image SVG + `View` segment hack, and replaces the "add `react-native-svg`" item in `Todo.md`. Needs a binary, Android minSdk 26, iOS 15.1. |
| Ink rendering (web) | **Keep the HTML `<canvas>`** (`note-sketch-pad.web.tsx`) | Skia on web costs ~2.9 MB gzipped CanvasKit wasm and changes the web entry point. Canvas 2D already works; feed it the same outlines (below). |
| Pen input, all platforms | **`react-native-gesture-handler` Pan + Hover gestures** (already installed, v3.3) | Checked in `node_modules`: native Android and iOS events carry `pointerType` (`STYLUS` vs `TOUCH`) and `stylusData` (`pressure`, `tiltX/Y`, `azimuthAngle`, `altitudeAngle`). That gives S Pen *and* Apple Pencil pressure on the UI thread, palm rejection (draw only with `STYLUS` once a pen is seen, finger scrolls), and hover (a cursor preview while the S Pen hovers). |
| S Pen extras | **`react-native-s-pen`** (already installed) | Keep it for what only it gives: eraser-tip `toolType`, side-button events (hold = temporary eraser or lasso, like Samsung), Air actions (page flip), pen insertion/removal (opens the pen tool). **Stop using its `SpenCanvas` for drawing**: it has one ink colour and cannot redraw saved strokes, which is why we clear it after every stroke today. |
| Stroke shape | **`perfect-freehand`** (pure JS) | Turns `[x, y, pressure]` points (we already store pressure) into a filled outline polygon with tapering and smoothing. Same output drawn by Skia (native) and Canvas 2D (web), so ink looks identical everywhere. Ships over the air. |
| Handwriting → text (on device) | **Google ML Kit Digital Ink Recognition** via a small **Expo module we write** | Works offline on Android and iOS, 300+ languages, input is strokes `(x, y, t)` — exactly our data. Also has shape (`zxx-Zsym-x-shapes`: rectangle, triangle, arrow, ellipse), emoji and autodraw models. Community RN wrappers (`react-native-digital-ink`, …) look small and unmaintained, so wrap it ourselves with the Expo Modules API (~1 Kotlin + 1 Swift file). Models download on demand (tens of MB per language). |
| Handwriting → text (web + fallback) | **Backend vision model via the existing OpenRouter route** | Render the selected strokes to a PNG, `POST /api/v1/ai/handwriting`, get text back. Works everywhere now and ships OTA; ML Kit later makes it offline and free. |
| Shape auto-fix (no native code) | **$Q / $P recognizer** (JS, Wobbrock & Vatavu) + our own fitting | Classify a stroke as line / rectangle / ellipse / triangle / arrow, then replace it with a clean fitted shape. Runs on web too. |
| Rejected | Apple PencilKit wrappers (`expo-pencilkit`, `react-native-pencil-kit`), webview editors (10tap, Lexical in a webview), tldraw/Excalidraw, `react-native-svg` for ink | PencilKit is iOS-only with a proprietary drawing format, so notes would not round-trip to Android/web. Webviews cost typing performance and native feel. tldraw/Excalidraw are web whiteboards, not paged notes. SVG struggles at thousands of strokes. |
| Later, maybe | Android `androidx.ink` / low-latency front-buffered rendering | If pen latency on Galaxy devices still feels behind Samsung Notes after Skia, an Expo module can draw the *wet* stroke natively and hand finished strokes to Skia. Not needed for v2. |

## 3. Document format: `canvas_v2`

Still one JSON document per note, still pages, so the page list, page sorter, undo stack and autosave keep their shape.

```ts
interface CanvasNoteV2 {
  version: 2;
  insertDefault: 'top' | 'bottom';
  pages: Page[];                       // 1–100
  inks: Record<string, InkBlock>;      // sketch blocks, referenced from Markdown
  assets: Record<string, AssetRef>;    // images, PDFs, page backgrounds (R2)
}

interface Page {
  id: string;
  template?: 'blank' | 'lined' | 'grid' | 'dots';
  background?: { assetId: string; pdfPage?: number }; // imported PDF page / photo
  markdown: string;                    // the text flow; sketch blocks appear as ![sketch](siso-ink://<inkId>)
  strokes: Stroke[];                   // page ink (overlay), page units like v1
}

interface InkBlock {
  id: string;
  width: 1000; height: number;         // own coordinate box, page units
  strokes: Stroke[];
  recognizedText?: string;             // from handwriting → text; feeds preview, search, AI summary
}

interface Stroke {
  id: string;
  tool: 'pen' | 'pencil' | 'highlighter' | 'shape';
  color: string;                       // #RRGGBB
  width: number;
  opacity?: number;                    // highlighter ≈ 0.35, drawn under text with multiply
  points: string;                      // delta-encoded [x, y, pressure] (see below)
  shape?: { kind: 'line' | 'rect' | 'ellipse' | 'triangle' | 'arrow'; box: [number, number, number, number]; rotation: number };
}

interface AssetRef { id: string; kind: 'image' | 'pdf' | 'pdf-page' | 'ink-render'; mime: string; bytes: number; width?: number; height?: number }
```

Key choices:

- **Markdown per page is canonical text.** `preview`, AI summary and search read `markdown` + every `recognizedText`, so handwriting becomes searchable.
- **`siso-ink://<id>` is never a real URL and never goes into the editor.** The page's Markdown is split at whole-line `![sketch](siso-ink://…)` lines: each text segment between them is its own `EnrichedMarkdownTextInput`, each sketch line is a live sketch view (Skia), and the segments are joined back into one Markdown string on save. Pages that aren't active render with the read-only `EnrichedMarkdownText`, whose `renderers.image` swaps the same lines for the same sketch view. No PNG per stroke, works offline, and the sketch stays vector on screen. Findings behind this are in §8.
- **Delta-encoded points** (`"x0,y0,p0;dx,dy,dp;…"` or base64 Int16) cut stroke JSON by roughly 3–4×. Ink is what will push notes past the 250,000-character limit; raise it (D1 rows can hold far more) once the encoding lands, and move the document body to R2 only if real notes outgrow D1.
- **Page ink stays in page units (1000 wide)**, with the text layer's font sizes scaled by `pixelWidth / 1000` exactly as v1 does, so margin notes stay next to the line they annotate. With rich text, wrap points can still differ slightly between iOS, Android and web fonts; Samsung has the same limit. A later refinement is to anchor overlay strokes to the paragraph under them (`anchor: { paragraphIndex, dy }`) so they move when text above them is edited.
- **Migration:** `canvas_v1` page `text` → `markdown` (v1 text is plain text, so escape Markdown characters), `strokes` → v2 strokes with `tool: 'pen'`. Markdown-format notes become one page whose `markdown` is their content. Convert on first edit, like v1 does today.

## 4. Files and images

- New **private** R2 bucket (e.g. `siso-note-files`). `CLAUDE.md` says `siso-assets` stays public-only, so note files must not go there.
- `POST /api/v1/notes/:id/assets` (auth + CSRF middleware, size/MIME checks, per-user quota) → `{ asset }`. `GET /api/v1/notes/:id/assets/:assetId` streams it after checking ownership.
- Native image components can't send the Bearer header, so the Worker also issues **short-lived signed URLs** (HMAC of asset id + expiry) that the editor and `expo-image` can load directly.
- **Images**: `expo-image-picker` (already in the binary) → resize with `expo-image-manipulator` → upload → `insertImage(signedUrl)` in Markdown (`![photo](siso-asset://<id>)`, resolved like sketches).
- **PDF import ("write on a PDF")**: render each PDF page to a PNG once on device (Android `PdfRenderer`, iOS PDFKit, via the same Expo module as ML Kit; `pdf.js` on web), upload the PNGs, and create one note page per PDF page with `background` set. Annotating a PDF is then just page ink over a background — no special mode.
- Other files (any type): an attachment chip in the header's paperclip menu, stored as an asset, not in the page flow.

## 5. Editor UX (Samsung Notes–style)

Bottom or side toolbar: **Keyboard · Pen · Highlighter · Eraser · Lasso · Text-from-handwriting · Shapes · Undo**.

- **Keyboard**: the page's `EnrichedMarkdownTextInput` becomes editable; a formatting bar above the keyboard (H1/H2, bold, italic, underline, lists, link, insert image, insert sketch) calls the ref methods; `onChangeState` lights up the active buttons.
- **Pen / Highlighter / Pencil**: the text input goes `pointerEvents="none"`, the Skia overlay takes `STYLUS` pointers. A finger scrolls; finger drawing only when no pen has been seen (or via a toggle), like web does today.
- **Pen settings sheet** (your second screenshot): pen types (fountain, calligraphy, ballpoint, pencil, marker = different `perfect-freehand` options: `thinning`, `smoothing`, `taper`), size slider with live preview stroke, colour row plus favourites.
- **Eraser**: whole-stroke (today) plus area eraser (split strokes at the eraser path). S Pen eraser tip / held side button = temporary eraser.
- **Lasso**: point-in-polygon selection of strokes → move, resize, recolour, delete, **Convert to text** (insert `recognizedText` into the Markdown at the cursor), **Make sketch block**.
- **Shapes**: draw and **hold the pen still for ~0.5 s** at the end of a stroke to snap it to a line/rectangle/ellipse/triangle/arrow (the Apple and Samsung gesture). Lines snap to 0°/45°/90°.
- **Straighten handwriting**: group strokes into lines by vertical overlap, fit a baseline per line (linear regression on stroke bottoms), rotate and shift each line to horizontal and onto the nearest ruled line of the `lined` template. Pure JS.
- **Hover**: S Pen hover shows a dot cursor in the current colour and size (Hover gesture with `pointerType === STYLUS`).
- **Air actions**: swipe left/right = previous/next page; side-button click cycles pen ↔ eraser (as today).

## 6. Phases

Ship order chosen so each phase is useful on its own, and everything that can go over the air does.

| Phase | What | Ships as | Status |
| :--- | :--- | :--- | :--- |
| 1 | `canvas_v2` format, pressure pens, highlighter, erasers, lasso, shape auto-fix, straighten, handwriting to text | Backend deploy + OTA update + web deploy | **Done** (2026-12-15) |
| 2 | Rich text (`react-native-enriched-markdown`), Skia ink, sketch blocks, images and files in R2 | New binary (bump `runtimeVersion`) | In progress: rich text, Skia ink, sketch blocks, stylus input and photos done; other files, PDF import and read-only inactive pages open |
| 3 | On-device handwriting and shapes (ML Kit), PDF import and annotation, anchored ink, search | New binary (Expo module) | Not started |

**Deploy order (every phase that changes the format):** backend first (`bun --cwd siso-backend db:migrate:remote` when there are new migrations, then `bun backend:deploy`), then the OTA app update, then the web client. An app that writes `canvas_v2` against an older backend has every save rejected.

### Phase 1 — OTA, no new native code — done

- [x] `canvas_v2` document: pen `tool` and optional `shape` per stroke, base64-VLQ delta-encoded points (`lib/ink-encoding.ts`), `canvas_v1` and Markdown notes convert on first edit.
- [x] Backend validation for both formats (`siso-backend/src/lib/canvas.ts`), plus a `409` when an app older than `canvas_v2` tries to overwrite a v2 note.
- [x] `perfect-freehand` pressure outlines on native (SVG image) and web (canvas `Path2D`) (`lib/ink-render.ts`).
- [x] Pens: ballpoint, fountain pen, pencil; highlighter under the ink; pen settings sheet (type, five sizes, palette, live preview).
- [x] Stroke eraser and area eraser ("Only what I touch"), which cuts strokes and joins the ends of a closed loop cut once.
- [x] Lasso: select, drag to move, recolour, delete.
- [x] Auto-fix shapes: line, rectangle, triangle, ellipse/circle (`lib/ink-shapes.ts`).
- [x] Straighten handwriting, line by line.
- [x] Handwriting to text: strokes → 1-bit PNG in JS (`lib/ink-raster.ts`) → `POST /api/v1/ai/handwriting` (OpenRouter free router) → appended to the page text.
- [x] Touch drawing fixes: while a drawing tool is selected, iOS 26's full-screen swipe-back is off, and the page list no longer scrolls under a vertical stroke (two fingers on a page or one on the margins scroll instead).
- [x] Verified on web and the iOS simulator. Not yet tried on Android or an S Pen device.

Differences from the original plan:
- Pages keep a plain `text` field; the `markdown` field, `inks` and `assets` arrive with Phase 2, when there is an editor and a renderer for them.
- Shape snapping uses corner detection and circularity instead of the $Q recognizer: simpler, no templates, and reliable in tests. Arrows are not recognized yet.
- "To text" appends the recognized text to the page text and removes the handwriting; it does not store a separate `recognizedText`.

### Phase 2 — new binary (bump `runtimeVersion` / app version)

- [x] Installed `@shopify/react-native-skia` 2.14.0, `expo-build-properties` (Android minSdk 26) and `react-native-enriched-markdown` 1.2.0 (stable, no images in the input, which the segmented design does not need); app version bumped to 1.1.0 so `runtimeVersion` changes; `package.json` has `"enriched-markdown": { enableCodeHighlight: false, enableMath: false }`.
- [x] Format: each page has `markdown` plus a plain-text mirror `text` (`lib/markdown-text.ts`); the server accepts the optional `markdown` (≤ 20,000 chars) in `canvas_v2`. Pages written by an older app (only `text`) load with their characters escaped, so words are never lost. Preview, summary and page sorter read the plain text.
- [x] Text layer → `EnrichedMarkdownTextInput` (`components/notes/rich-page-editor.tsx`) + formatting bar (`rich-text-bar.tsx`: H1, H2, bold, italic, underline, strikethrough, bullets, numbers). The editor is uncontrolled, so document changes from elsewhere (undo, handwriting to text) go in through `setValue`.
- [ ] Not done yet: inactive pages rendered with `EnrichedMarkdownText` (today every page mounts one editor per text segment, so a 100-page note is heavy). Pages are already split into segments at sketch lines (see the sketch blocks item below). Checked on the iOS simulator and web; the Galaxy Tab build was run by the owner.
- [x] Native ink rendering → Skia (`components/note-skia-ink.tsx`): saved strokes, the stroke being drawn, the lasso selection group and the lasso loop, all from the same `ink-render.ts` outlines (an SVG path string loaded with `Skia.Path.MakeFromSVGString`, cached per stroke). One GPU canvas per page is heavy, so only pages within 2 of the active one use Skia; farther pages and the page-sorter thumbnails keep the SVG image (`skia` prop of `NoteSketchPad`). Checked on the iOS simulator: pen, highlighter, lasso select and drag, and a real S Pen note.
- [x] Stylus input through gesture-handler 3.3 (`components/note-stylus-surface.tsx`, rules in `lib/stylus-input.ts`), used by the `touch` engine (iOS and Android that is not Samsung) in place of the React Native touch responder: a stylus always draws with its reported pressure; once a pen has been seen (10 minutes), a finger or palm never draws and scrolls the page list instead; before that, one finger draws and two scroll, as before. A ring the size of the pen or eraser follows a hovering stylus (Apple Pencil hover, Android styluses). The app root is now wrapped in `GestureHandlerRootView`. Checked on the iOS simulator with a finger (draw, tap dot, eraser, two-finger scroll); the stylus-only paths (pressure, palm rejection, hover) are untested because no Pencil or S Pen was available.
- **Decision: the Samsung S Pen canvas stays.** gesture-handler reports the S Pen's eraser end as plain `STYLUS` on Android (`Extensions.kt` maps `TOOL_TYPE_ERASER` to the stylus type), so the native `SpenCanvas` is still the only way to erase with the pen's tail. Samsung therefore keeps the `spen` engine (stylus-only input, finger scrolls); retiring it would lose the eraser tip. Tilt is available in `stylusData` but unused: the outlines have no tilt shading yet.
- [x] One toolbar instead of a tool palette plus a format bar (`components/notes/note-side-toolbar.tsx`, `format-actions.ts`): Keyboard and Pen are modes, undo and redo stay in both, then the row swaps between the format buttons (headings, bold, italic, underline, strikethrough, lists) and the ink tools (highlighter, eraser, lasso, colors). It scrolls (vertical on wide screens, horizontal on phones) and on web has a button at the end that scrolls it. Checked on the Galaxy Tab (via agent-device), the iPhone simulator and web.
- [ ] Still open on the S Pen: hover ring on the Samsung canvas, and Air actions (page flip) beyond the existing side button.
- [x] Sketch blocks (`siso-ink://`). Insert > Sketch adds a block after the text being typed in and opens it for drawing; tapping a block with the keyboard tool reopens it. A block is `{ id, height, strokes }` in the note-level `inks` map (`canvas_v2`, validated by the server: at most 100 blocks, height 120–6000), and the page Markdown holds the whole line `![sketch](siso-ink://<id>)`. Pages render as alternating editors and sketch views (`lib/sketch-blocks.ts`, `components/notes/page-body.tsx`, `sketch-block.tsx`); each block has Done, Add space and Delete, the page ink layer is off while one is open, and lasso, eraser, shapes and handwriting-to-text work inside blocks. Blocks no page points at are dropped on save, and Delete keeps the strokes in the undo history. Checked on the iOS simulator. Older apps ignore `inks` and show only the page text, so a note edited in one loses its sketches.
- [x] Photos in R2 (`docs/note-images.md`): Insert > Photo shrinks the picture, stores it on the device and queues the upload (`lib/asset-sync.ts`, survives leaving the note and restarting the app), a private `siso-note-files` bucket behind `PUT/GET /api/v1/notes/:id/assets/:assetId`, a `note_assets` table, the note-level `assets` map and `![photo](siso-asset://<id>)` blocks. **Changed from the plan:** no signed URLs; clients download through the authenticated route and keep a local copy. Checked on web (offline retry, a second device with no local copy, delete and undo) and the iOS simulator (picker, upload, offline queue).
- [x] Links (`docs/note-links.md`): a Link button in the format row (add, edit, open, remove), tappable links and bare URLs in reading mode, Cmd/Ctrl-click on web, and an address check that only allows web, mail and phone links.
- [ ] Other files (attachments chip, PDF import), `recognizedText` on blocks, and inactive pages rendered read-only with `EnrichedMarkdownText`.

### Phase 3

- [ ] `siso-ink` Expo module: ML Kit Digital Ink (offline handwriting + shape model) and PDF page rendering; PDF import as page backgrounds.
- [ ] Paragraph-anchored overlay ink; page templates; search across notes using Markdown + recognized text.

## 7. Risks to check before committing to this

1. ~~Inline image interaction in `EnrichedMarkdownTextInput`~~ **Answered by the spike (§8):** the editor can't host sketch blocks, so pages are split into segments. Remaining risk: moving the caret between segments (arrow keys, Backspace at the start of a segment) needs our own handling with `onKeyPress` and `setSelection`.
2. **Text/ink alignment across platforms**: with scaled font sizes, compare line wraps of the same note on iOS, Galaxy and Chrome at page width 1000. If drift is visible, pin one bundled font for note text.
3. **One editor per page**: 100 native editors in a list is heavy. Mount the editor only for the active page and render other pages with the read-only `EnrichedMarkdownText` (same styles).
4. **Enriched editor gaps**: no checklists/code in the input today. Check their roadmap; checklists are a common notes feature.
5. **Size limits**: measure a dense handwritten page after delta encoding before raising the 250,000-character cap.

## 8. Spike results: sketch images in `react-native-enriched-markdown` (2026-12-15)

Question: can a sketch block live inside the rich text editor as a tappable image? Tested with a throwaway screen in a separate checkout (nothing in this repo changed), on web in the browser and on iOS in the simulator, plus a read of the library source for Android.

| Finding | Version | How we know |
| :--- | :--- | :--- |
| **The stable editor has no images at all.** `insertImage` exists only in the nightly (`1.3.0-nightly-20261213`); 1.2.0's `EnrichedMarkdownTextInput` has no image method. | 1.2.0 vs nightly | Source of both npm packages |
| **Editor images are small inline glyphs, not blocks.** They sit inside the line of text at the caret, sized to one square box (`markdownStyle.inlineImage.size`, default 20 pt). `insertImage` does not start a new paragraph: the Markdown came out as `Text after the sketch.![sketch](…)`. Same on iOS (`NSTextAttachment`, `isInline:YES`), Android (`InputImageSpan`, `isInline = true`) and web. | nightly | Web run + iOS/Android source |
| **The editor has no image tap event and no `resolveImageSource`.** A `siso-ink://` image shows as a broken image. | nightly | Web run + props/type definitions |
| **Custom URLs survive the round trip.** `![sketch](siso-ink://new1)` comes back unchanged from `onChangeMarkdown` and `getMarkdown()`. A `data:` URI also works but is written in full into the Markdown (≈1 KB for a tiny SVG), so never use it as storage. | nightly | Web run |
| **The read-only renderer can host live sketch views.** `EnrichedMarkdownText` with `flavor="github"` and `renderers.image` replaced the image-only paragraph `![sketch](siso-ink://abc123)` with our own full-width React component, and taps reached it (`onPress` fired). `resolveImageSource` turned an inline `siso-ink://` image in a sentence into a real image. Task lists render too. | 1.2.0 and nightly | Web run + iOS run (below) |
| Web setup: works with Metro as is (the WASM parser is inlined in the JS bundle, no config). | nightly | Web run |
| Native install: the postinstall downloads code-highlighting grammars and iOS math assets; with `"enriched-markdown": { "enableCodeHighlight": false, "enableMath": false }` in `siso-client/package.json` nothing is downloaded, and `bun` blocks the postinstall by default anyway (`bun pm trust` would allow it). | nightly | Install + podspec |

**iOS simulator run** (iPhone 17 Pro, dev build of the app with the nightly installed) matched web:

- The editor drew each image as a 120 pt box (the size we set) inside the line. Inserting at the end of a line glued it to the text: `Text after the sketch.![sketch](siso-ink://new1)`.
- Tapping an image in the editor only put the text cursor next to it, as if it were a character.
- `siso-ink://` showed the placeholder box, and so did a `data:image/svg+xml` URI: iOS can't draw SVG in the editor, so any real image there must be PNG or JPEG.
- In `EnrichedMarkdownText`, the `renderers.image` sketch view drew at full width and a tap reached our `onPress`. The inline `siso-ink://` image in a sentence fell back to an alt-text chip, because the resolved source was SVG.
- Build note: `pod install` fails under a non-UTF-8 shell locale (`export LANG=en_US.UTF-8`). Nothing else needed configuring.

Not run: Android (no device or emulator here, and the S Pen needs a Galaxy). The Android source uses the same inline-span design, so expect the same result.

**Decision:** sketch blocks can't be images inside the editor. Use the **segmented page** described in §3: split the page's Markdown at whole-line `![sketch](siso-ink://…)` lines, give each text segment its own editor, draw a live sketch view between them, and render pages that aren't active with `EnrichedMarkdownText` + `renderers.image`. Keep the Markdown format exactly as proposed: only the rendering changed. Wait for `insertImage` to reach a stable release before using photo images *inside* text; photos can use the same segment approach (`![photo](siso-asset://…)`) in the meantime.

## Sources

- enriched-markdown: <https://github.com/software-mansion/enriched-markdown>, <https://docs.swmansion.com/enriched-markdown/getting-started>
- Expo rich text guide: <https://docs.expo.dev/guides/editing-richtext/>
- React Native Skia: <https://wcandillon.github.io/react-native-skia/docs/getting-started/installation/>, web: <https://wcandillon.github.io/react-native-skia/docs/getting-started/web/>
- react-native-s-pen: <https://github.com/alihamzaazhar/react-native-s-pen>
- ML Kit Digital Ink Recognition: <https://developers.google.com/ml-kit/vision/digital-ink-recognition>
- perfect-freehand: <https://github.com/steveruizok/perfect-freehand>
- $-family recognizers ($P, $Q): <https://depts.washington.edu/acelab/proj/dollar/index.html>
- PencilKit wrappers (rejected): <https://github.com/mym0404/react-native-pencil-kit>
- Samsung Notes: <https://www.samsung.com/africa_en/apps/samsung-notes/>
