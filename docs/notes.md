# Notes (`siso-backend` + `siso-client`)

A signed-in user can keep many notes. Each note is a title plus a stack of pages; every page has a keyboard text layer and a pen ink layer, like Samsung Notes. The Notes tab shows notes as a grid of book covers; tapping one opens the multi-page editor.

Notes written by AI agents appear in the same grid with a different cover, but are a separate feature with their own table, API and read-only screen (`docs/agents.md`, Agent notes). The tab reloads both lists every time it is opened.

The ink tools are: pressure-shaped pens (ballpoint, fountain pen, pencil), a highlighter, a stroke or area eraser, and a lasso that moves, recolours, deletes, straightens or converts handwriting to typed text. Auto-fix shapes snaps lines, rectangles, triangles and ellipses. Everything ships over the air; nothing needs a new binary. Photos inside the text flow are covered in `docs/note-images.md`, links in `docs/note-links.md`. The plan for later phases (rich text, Skia, sketch blocks, files) is in `docs/notes-v2-proposal.md`.

## Data model (D1, `migrations/0003_notes.sql`, `0010_notes_canvas.sql`)

| Column | Notes |
| :--- | :--- |
| `id` | UUID |
| `user_id` | Owner, FK to `users` (`ON DELETE CASCADE`; `DELETE /auth/me` also deletes notes explicitly) |
| `title` | 1–120 characters, trimmed. Defaults to `Untitled` on create |
| `content` | Up to 250,000 characters, default empty. Encoded as `format` says |
| `format` | `markdown` (default, the original format), `canvas_v1` or `canvas_v2` (multi-page JSON, below). Clients now write `canvas_v2` |
| `preview` | Plain text for the list, written on every content save: the first 200 characters of Markdown, or the pages' typed text of a canvas note |
| `created_at`, `updated_at` | ISO timestamps. `updated_at` changes on every `PATCH` and drives list order |

Index: `idx_notes_user_updated (user_id, updated_at DESC)`.

### Canvas format (`canvas_v2`, and `canvas_v1`)

New edits are saved as one versioned JSON document, so a note drawn with an S Pen on Android renders the same on web and iOS (types in `siso-client/src/lib/canvas-note.ts`, server checks in `siso-backend/src/lib/canvas.ts`):

```ts
interface CanvasNoteV2 {
  version: 2;
  insertDefault: 'top' | 'bottom';   // where "Add page" puts new paper, per note
  pages: Array<{
    id: string;
    text: string;                    // keyboard text layer, ≤ 10,000 characters
    continues?: true;                // the text carries on from the page before (automatic page)
    strokes: Array<{
      id: string;
      tool: 'pen' | 'fountain' | 'pencil' | 'highlighter';
      color: string;                 // #RRGGBB
      width: number;                 // page units (the line's diameter)
      points: string;                // encoded [x, y, pressure] list, see below
      shape?: 'line' | 'rectangle' | 'ellipse' | 'triangle'; // set by Auto-fix shapes
    }>;
  }>;                                // 1–100 pages
}
```

- **Page units, not pixels.** A page is 1000 units wide and at least 1414 tall (A4). Each client scales by `pixelWidth / 1000`, including the text layer's font size and padding, so ink stays where it was drawn relative to the text on every screen. A page grows taller only for what cannot move to the next one (see Page flow).
- **Page flow** (`lib/page-flow.ts`, pure functions; `hooks/use-page-flow.ts` runs them). While typing, pasting or adding a photo, whole paragraphs and list items that run past the bottom move to the next page, and the caret goes with them. They go into the next page only if it has `continues`; otherwise a new `continues` page is inserted, so text never spills into a page the user made. Ink stays where it is.
  - The device that edits decides the breaks and they are saved. Opening a note never moves text: a device that wraps slightly differently lets the page stretch. Pages already more than 3 lines too long are left alone; `⋮` → Fit text to pages splits them, and also closes gaps left by deleted text.
  - A pass reads the page's real height before moving anything and moves a little too little rather than too much, then measures again. Text moves are part of the typing's undo step. Undo and redo never trigger a pass.
  - Backspace at the start of a continued page joins it to the page above (web and Android; the iOS editor does not report that key, so use Fit text to pages there). Continued pages left empty are dropped when entering reading mode or going back.
  - Limits: a single paragraph longer than a page stretches it, and a numbered list that crosses a page starts again at 1 in the editor.
- **Encoded points** (`lib/ink-encoding.ts`). x and y are whole page units and pressure 0–100. The first point is absolute; every later one is the difference from the one before. Each number is written as a base64 VLQ (the source-map scheme), so a point usually takes 3 characters (about 14 in `canvas_v1`). Points closer than 1.5 units are dropped.
- **Pens** (`lib/ink-render.ts`). Each stroke is drawn as a filled outline from [`perfect-freehand`](https://github.com/steveruizok/perfect-freehand), so pressure changes the width. Fountain pens thin and taper the most. Fingers and mice report no pressure, so for them the fountain pen uses drawing speed instead. Pencil is drawn at 82% opacity, the highlighter at 38% and under all other ink. Snapped `shape` strokes are drawn as an even line through their points, which keeps corners sharp.
- **Limits:** 100 pages, 5,000 strokes per page, 5,000 points per stroke, 250,000 characters of JSON in all. The client shows "Too large to save" rather than sending a note over the limit.
- **`canvas_v1`** (older clients) is the same document with `version: 1`, no `tool` or `shape`, and `points` as JSON `[x, y, pressure]` arrays. It loads as `pen` strokes and is rewritten as `canvas_v2` on its first edit.
- **Older apps.** An app build from before `canvas_v2` would show a v2 note's raw JSON and could save it back as Markdown or `canvas_v1`. The server therefore refuses (`409`) any content update that would replace a `canvas_v2` note with an older format. Renames still work. Ship the client update (OTA) together with the backend.
- **Markdown notes** (the original format: `#`/`##` headings, `-` bullets, `**bold**`, `*italic*`) open in the canvas editor as text pages, with their markers kept as typed text. They are only rewritten as a canvas note on their first edit. Content sent without `format` is Markdown, which is what app builds from before canvas notes send.

## API

All routes require authentication (cookie or Bearer, same as the auth routes). Mutations also go through `requireCsrfForCookieAuth`. Responses are `Cache-Control: no-store`. A note that does not exist **or belongs to another user** returns `404`.

| Method | Endpoint | Success | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/notes` | `200` | `{ notes: [{ id, title, preview, format, createdAt, updatedAt }] }`, newest edit first, max 200. `preview` is the stored plain-text preview (no full content in the list) |
| `POST` | `/api/v1/notes` | `201` | Body `{ title?, content?, format? }` (all optional). Returns `{ note }`. `409` once the user has 200 notes |
| `GET` | `/api/v1/notes/:id` | `200` | `{ note: { id, title, content, format, createdAt, updatedAt } }` |
| `PATCH` | `/api/v1/notes/:id` | `200` | Body with `title` and/or `content` (at least one), plus `format` when content is a canvas document. Returns the updated `{ note }` |
| `DELETE` | `/api/v1/notes/:id` | `204` | Deletes the note |

`format` is only accepted together with `content` (`400` otherwise); content without it is stored as Markdown. A canvas body that is not well formed for its format returns `400 Invalid canvas note: …`. Replacing a `canvas_v2` note's content with `markdown` or `canvas_v1` returns `409` (see "Older apps" above).

Handwriting to text uses `POST /api/v1/ai/handwriting` (`routes/ai.ts`), with body `{ image }`. `image` is a `data:image/png;base64,…` URL, at most 300,000 characters. The client draws the selected strokes into a 1-bit PNG in plain JavaScript (`lib/ink-raster.ts`). The server sends it to OpenRouter's free router (`openrouter/free`, which picks a free model that accepts images) and returns `{ text, model }`. Limit: 30 requests per user per 15 minutes. The image is never stored or logged.

Limits: request body 1 MiB (`413` above that), title 120 characters, content 250,000 characters, 200 notes per user. CORS allows `PATCH`. The AI summary endpoint keeps its own limits (256 KiB body, 50,000 characters of text).

## Client

- **Tab**: `src/app/(tabs)/notes.tsx`, registered in `components/app-tabs.tsx` and `app-tabs.web.tsx`. Pull to refresh, empty/error states, "+" creates a note and opens it.
- **Editor**: `src/app/note/[id].tsx`, in the signed-in `<Stack.Protected>` group, composed from `src/components/notes/`:
  - `note-header.tsx`: back, inline title, save state, and Reading mode, which locks text and ink, hides the tools and shows a "Return to edit mode" pill. It also has the `+` Insert menu (Add page at the default position, Add paper on top or at bottom, the default Top/Bottom toggle), the Page sorter, and `⋮` (Summarise with AI, Share as text, Fit text to pages, two-tap Delete).
  - `note-page-list.tsx`: the grey workspace that stacks every page vertically with "Add paper on top" above page 1 and "Add paper at bottom" below the last; the page nearest the middle of the screen is the active page.
  - `note-page-card.tsx`: one white A4 sheet: the text layer (a multiline `TextInput`, editable with the Keyboard tool), the ink layer on top, and an `n/N` counter.
  - `note-side-toolbar.tsx`: the tool palette, a 48 px column on the right on wide screens and a sideways-scrolling bar under the header on phones. Tools: Keyboard (focuses the active page's text), Pen, Highlighter, Eraser and Lasso, then three quick colours for the current pen, then Undo/Redo. Tapping the selected Pen, Highlighter or Eraser again (or long-pressing it) opens its settings.
  - `pen-settings-sheet.tsx`: the pen type (Ballpoint, Fountain pen, Pencil), five sizes, the 10-colour palette (5 for the highlighter), a live preview stroke, and the Auto-fix shapes switch. The eraser has its mode (Whole strokes or Only what I touch) and a size. Settings last for the app session (`lib/pen-settings.ts`).
  - `ink-selection-bar.tsx`: appears when the lasso has selected strokes. Its actions are To text, Straighten, Colour, Delete and Done. Drag inside the dashed box on the page to move the selection.
  - `page-sorter-modal.tsx`: thumbnails to jump to, reorder or delete pages, and add paper.
  - Icons use `expo-symbols` (`note-icons.tsx`: SF Symbols on iOS, the Material Symbols font loaded as a JS asset on Android and web), so they ship in an OTA update. New nano-icons glyphs would need a new binary.
  - On iOS 26 and later, swiping anywhere goes back by default, which would take horizontal pen and finger strokes. While a drawing tool is selected the editor turns that off (`fullScreenGestureEnabled`), so only the edge swipe goes back.
- **Ink input** (`hooks/use-ink-input.ts`) turns pointer positions into document edits the same way on every surface:
  - The pen and highlighter add a stroke (snapped by `lib/ink-shapes.ts` when Auto-fix shapes is on).
  - The stroke eraser removes whole strokes it touches. The area eraser cuts strokes where it passes and keeps the pieces (`lib/ink-geometry.ts` `eraseArea`); a closed loop cut once becomes one open line.
  - The lasso selects strokes with at least half of their points inside the loop. A drag that starts inside the selection moves it.
  - Each gesture is one `InkEdit` (`remove` / `add` / `replace` / `text`, applied by `applyInkEdit`), so it is one undo step.
- **Smart ink** (`lib/ink-shapes.ts`, no model, works offline):
  - Auto-fix shapes snaps a stroke 110+ page units across that reads as a line, triangle, rectangle or ellipse. It uses corner detection (Ramer–Douglas–Peucker) and circularity. Angles within 8° of horizontal, vertical or 45° snap to them, and near-circles become circles. Smaller strokes are left alone, so handwriting is never changed.
  - Straighten groups the selected strokes into lines of writing and levels each line tilted 1°–30°.
  - To text sends the selection to the handwriting route above. It appends the result to the page's typed text and removes the handwriting, in one undo step.
- **Drawing surfaces** (`src/components/note-sketch-pad.tsx` and `.web.tsx`), picked by `hooks/use-note-engine.ts`. Native ink uses only modules already in the app binary, so the editor ships over the air:
  - Saved strokes become one SVG image per page (`strokesSvgUri`, a base64 `data:` URI of filled outlines, in page units) shown by `expo-image`. A hidden second image loads each new version and the visible one swaps once it is ready.
  - Strokes the image does not show yet (the stroke being drawn, a just-finished one, or all of them if the image fails to load) are drawn as rotated `View` segments, each as wide as the pen at that point. Translucent pens are drawn inside one translucent group.
  - A lasso selection is its own image, so dragging it only moves that image.
  - Moving native ink to Skia is planned for the next binary (`Todo.md`, `docs/notes-v2-proposal.md`).
  - `spen`: Android with the `react-native-s-pen` canvas, used when the S Pen SDK reports support or the maker is Samsung. The native `SpenCanvas` takes stylus input only, so a finger scrolls between pages while the pen draws, and its eraser tip erases. It reports points in physical pixels (divided by `PixelRatio`). The canvas is input only: it is drawn fully transparent (`opacity: 0`; Android still delivers the pen to it), and the live line is drawn by our `View` segments like on iOS. It has to be: the library's view paints an opaque `#E9EDDF` background of its own, which a `backgroundColor` style cannot remove on Android (React Native ignores `transparent` there and keeps a view's own background under any colour it sets), so a visible canvas hid the page's text and saved ink. Its point list is cleared after each stroke. Detaching the pen (or opening a note with it detached) selects the Pen tool, and the side button cycles the three quick colours.
  - `touch`: iOS and other Android devices. The responder system draws with a finger or Apple Pencil (`force` as pressure). While a drawing tool is selected the page list does not scroll by itself, because iOS and Android would otherwise turn vertical strokes into a scroll. One finger on a page always draws. Two fingers on a page scroll the list, and a stroke the second finger interrupts is discarded. One finger on the grey margins also scrolls. The Keyboard tool and Reading mode scroll normally (`note-page-list.tsx` `panScroll`).
  - `web`: an HTML `<canvas>` with pointer events (coalesced events, pen pressure, pen eraser button). Strokes are filled `Path2D` outlines from the same `ink-render.ts`. Once a pen has touched a page, finger touches scroll instead of drawing (palm rejection).
- **Undo/redo** keeps up to 100 earlier document states (edits never mutate a document, so this is cheap). Typing on one page within 1.2 s is a single step; undo scrolls back to the page it changed. On web, Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y work outside text fields.
- **Autosave** runs 700 ms after the last edit and again when leaving the screen. Saves are queued so they never overlap. A note is only re-sent when its document object changed since the last load or save, so opening a Markdown note does not convert it.
- **Summarise** sends all pages' typed text (not ink) to `/api/v1/ai/summarise` and adds the result as a new first page. Convert handwriting with the lasso's To text first to include it.
- **State**: `src/store/notes-store.ts` (Zustand, in-memory) holds the list; `applySaved` rebuilds a saved note's preview locally (`notePreview` in `canvas-note.ts`). `_layout.tsx` resets it when the session ends so one account's notes never show for the next.
- **HTTP**: `src/lib/notes-api.ts` reuses `authFetch` from `auth-api.ts`.

## Not built yet

Search, folders/tags, offline editing (photos are the exception: they are stored on the device and uploaded by a queue, see `docs/note-images.md`), sharing, pagination beyond 200 notes, PDFs and other files, page templates, pinch zoom, resizing a lasso selection. The two-finger and margin scrolling while drawing has no momentum. Converted text is appended to the page's text rather than placed where the handwriting was. Phase 2 and 3 of `docs/notes-v2-proposal.md` cover rich text, Skia ink, sketch blocks, files and on-device handwriting recognition.
