# Notes (`siso-backend` + `siso-client`)

A signed-in user can keep many notes. Each note is a title plus a stack of pages; every page has a keyboard text layer and a pen ink layer, like Samsung Notes. The Notes tab shows notes as a grid of book covers; tapping one opens the multi-page editor.

## Data model (D1, `migrations/0003_notes.sql`, `0010_notes_canvas.sql`)

| Column | Notes |
| :--- | :--- |
| `id` | UUID |
| `user_id` | Owner, FK to `users` (`ON DELETE CASCADE`; `DELETE /auth/me` also deletes notes explicitly) |
| `title` | 1–120 characters, trimmed. Defaults to `Untitled` on create |
| `content` | Up to 250,000 characters, default empty. Encoded as `format` says |
| `format` | `markdown` (default, the original format) or `canvas_v1` (multi-page JSON, below) |
| `preview` | Plain text for the list, written on every content save: the first 200 characters of Markdown, or the pages' typed text of a canvas note |
| `created_at`, `updated_at` | ISO timestamps. `updated_at` changes on every `PATCH` and drives list order |

Index: `idx_notes_user_updated (user_id, updated_at DESC)`.

### Canvas format (`canvas_v1`)

New edits are saved as one versioned JSON document, so a note drawn with an S Pen on Android renders the same on web and iOS (types in `siso-client/src/lib/canvas-note.ts`, server checks in `siso-backend/src/lib/validation.ts` `validateCanvasContent`):

```ts
interface CanvasNotePayload {
  version: 1;
  insertDefault: 'top' | 'bottom';   // where "Add page" puts new paper, per note
  pages: Array<{
    id: string;
    text: string;                    // keyboard text layer, ≤ 10,000 characters
    strokes: Array<{
      id: string;
      color: string;                 // #RRGGBB; the toolbar offers #111111, #E5252A, #22C55E
      width: number;                 // page units
      points: Array<[number, number, number]>; // [x, y, pressure]
    }>;
  }>;                                // 1–100 pages
}
```

- **Page units, not pixels.** A page is 1000 units wide and at least 1414 tall (A4). Each client scales by `pixelWidth / 1000`, including the text layer's font size and padding, so ink stays where it was drawn relative to the text on every screen. A page grows taller when its text or ink runs past the bottom.
- **Compact strokes.** x and y are rounded to whole units, pressure to two decimals, and points closer than 1.5 units are dropped. Strokes render with a constant width (pressure is stored for later use).
- **Limits:** 100 pages, 5,000 strokes per page, 5,000 points per stroke, 250,000 characters of JSON in all. The client shows "Too large to save" rather than sending a note over the limit.
- **Markdown notes** (the original format: `#`/`##` headings, `-` bullets, `**bold**`, `*italic*`) open in the canvas editor as text pages with their markers kept as typed text, and are only rewritten as `canvas_v1` on their first edit. Content sent without `format` is Markdown, which is what app builds from before canvas notes send. Those older builds show a canvas note's raw JSON, so ship the client update (OTA) with the backend.

## API

All routes require authentication (cookie or Bearer, same as the auth routes). Mutations also go through `requireCsrfForCookieAuth`. Responses are `Cache-Control: no-store`. A note that does not exist **or belongs to another user** returns `404`.

| Method | Endpoint | Success | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/notes` | `200` | `{ notes: [{ id, title, preview, format, createdAt, updatedAt }] }`, newest edit first, max 200. `preview` is the stored plain-text preview (no full content in the list) |
| `POST` | `/api/v1/notes` | `201` | Body `{ title?, content?, format? }` (all optional). Returns `{ note }`. `409` once the user has 200 notes |
| `GET` | `/api/v1/notes/:id` | `200` | `{ note: { id, title, content, format, createdAt, updatedAt } }` |
| `PATCH` | `/api/v1/notes/:id` | `200` | Body with `title` and/or `content` (at least one), plus `format` when content is a canvas document. Returns the updated `{ note }` |
| `DELETE` | `/api/v1/notes/:id` | `204` | Deletes the note |

`format` is only accepted together with `content` (`400` otherwise); content without it is stored as Markdown. A `canvas_v1` body that is not well formed returns `400 Invalid canvas note: …`.

Limits: request body 1 MiB (`413` above that), title 120 characters, content 250,000 characters, 200 notes per user. CORS allows `PATCH`. The AI summary endpoint keeps its own limits (256 KiB body, 50,000 characters of text).

## Client

- **Tab**: `src/app/(tabs)/notes.tsx`, registered in `components/app-tabs.tsx` and `app-tabs.web.tsx`. Pull to refresh, empty/error states, "+" creates a note and opens it.
- **Editor**: `src/app/note/[id].tsx`, in the signed-in `<Stack.Protected>` group, composed from `src/components/notes/`:
  - `note-header.tsx`: back, inline title, save state, Reading mode (locks text and ink, hides the tools, shows a "Return to edit mode" pill), `+` Insert menu (Add page at the default position, Add paper on top / at bottom, default Top/Bottom toggle), Page sorter, and `⋮` (Summarise with AI, two-tap Delete).
  - `note-page-list.tsx`: the grey workspace that stacks every page vertically with "Add paper on top" above page 1 and "Add paper at bottom" below the last; the page nearest the middle of the screen is the active page.
  - `note-page-card.tsx`: one white A4 sheet: the text layer (a multiline `TextInput`, editable with the Keyboard tool), the ink layer on top (interactive with Pen or Eraser), and an `n/N` counter.
  - `note-side-toolbar.tsx`: the 48 px tool palette on the right: Keyboard (focuses the active page's text), Pen, Eraser (removes whole strokes it touches), Black/Red/Green ink, Undo/Redo.
  - `page-sorter-modal.tsx`: thumbnails to jump to, reorder or delete pages, and add paper.
  - Icons use `expo-symbols` (`note-icons.tsx`: SF Symbols on iOS, the Material Symbols font loaded as a JS asset on Android and web), so they ship in an OTA update. New nano-icons glyphs would need a new binary.
- **Drawing surfaces** (`src/components/note-sketch-pad.tsx` and `.web.tsx`), picked by `hooks/use-note-engine.ts`. Native ink uses only modules already in the app binary, so the editor ships over the air: saved strokes are one SVG image per page (`strokesSvgUri`, a base64 `data:` URI in page units) shown by `expo-image`. A hidden second image loads each new version and the visible one swaps once it is ready. Strokes the image does not show yet (the stroke being drawn, a just-finished one, or all of them if the image fails to load) are drawn as rotated `View` segments. Moving to `react-native-svg` is planned for the next binary (`Todo.md`).
  - `spen`: Android with the `react-native-s-pen` canvas, when the S Pen SDK reports support or the maker is Samsung. The native `SpenCanvas` takes stylus input only, so a finger scrolls between pages while the pen draws; its eraser tip erases. It reports points in physical pixels (divided by `PixelRatio`). Each finished stroke is added to the document and the native canvas is cleared, because it cannot redraw saved strokes or more than one colour. Detaching the pen (or opening a note with it detached) selects the Pen tool; the side button cycles the ink.
  - `touch`: iOS and other Android devices. The responder system draws with a finger or Apple Pencil (`force` as pressure).
  - `web`: an HTML `<canvas>` with pointer events (coalesced events, pen pressure, pen eraser button). Once a pen has touched a page, finger touches scroll instead of drawing (palm rejection).
- **Undo/redo** keeps up to 100 earlier document states (edits never mutate a document, so this is cheap). Typing on one page within 1.2 s is a single step; undo scrolls back to the page it changed. On web, Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y work outside text fields.
- **Autosave** runs 700 ms after the last edit and again when leaving the screen. Saves are queued so they never overlap. A note is only re-sent when its document object changed since the last load or save, so opening a Markdown note does not convert it.
- **Summarise** sends all pages' typed text (not ink) to `/api/v1/ai/summarise` and adds the result as a new first page.
- **State**: `src/store/notes-store.ts` (Zustand, in-memory) holds the list; `applySaved` rebuilds a saved note's preview locally (`notePreview` in `canvas-note.ts`). `_layout.tsx` resets it when the session ends so one account's notes never show for the next.
- **HTTP**: `src/lib/notes-api.ts` reuses `authFetch` from `auth-api.ts`.

## Not in the MVP

Search, folders/tags, offline editing, sharing, pagination beyond 200 notes, rich text formatting in the text layer, pressure-varying stroke width, the highlighter, lasso and AI/OCR pen tools, page templates, images, pinch zoom, and two-finger scrolling while drawing with a finger on non-S Pen touch devices (scroll from the grey margin or switch to the Keyboard tool).
