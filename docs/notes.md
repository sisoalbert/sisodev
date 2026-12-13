# Notes (`siso-backend` + `siso-client`)

A signed-in user can keep many notes. Each note is a "page": a title plus rich text content. The Notes tab shows them as a grid of book covers; tapping one opens the page.

## Data model (D1, `migrations/0003_notes.sql`)

| Column | Notes |
| :--- | :--- |
| `id` | UUID |
| `user_id` | Owner, FK to `users` (`ON DELETE CASCADE`; `DELETE /auth/me` also deletes notes explicitly) |
| `title` | 1–120 characters, trimmed. Defaults to `Untitled` on create |
| `content` | Up to 50,000 characters, default empty |
| `created_at`, `updated_at` | ISO timestamps. `updated_at` changes on every `PATCH` and drives list order |

Index: `idx_notes_user_updated (user_id, updated_at DESC)`.

### Rich text format

There is no editor library. `content` is stored as a small Markdown subset, so it stays plain text in the API and database:

| Markup | Result |
| :--- | :--- |
| `# text` / `## text` | Heading / subheading |
| `- text` | Bullet |
| `**text**` | Bold |
| `*text*` | Italic |

The client parses and renders it in `src/lib/rich-text.ts` and `src/components/rich-text-view.tsx`.

## API

All routes require authentication (cookie or Bearer, same as the auth routes). Mutations also go through `requireCsrfForCookieAuth`. Responses are `Cache-Control: no-store`. A note that does not exist **or belongs to another user** returns `404`.

| Method | Endpoint | Success | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/notes` | `200` | `{ notes: [{ id, title, preview, createdAt, updatedAt }] }`, newest edit first, max 200. `preview` is the first 200 characters of content (no full content in the list) |
| `POST` | `/api/v1/notes` | `201` | Body `{ title?, content? }` (both optional). Returns `{ note }`. `409` once the user has 200 notes |
| `GET` | `/api/v1/notes/:id` | `200` | `{ note: { id, title, content, createdAt, updatedAt } }` |
| `PATCH` | `/api/v1/notes/:id` | `200` | Body with `title` and/or `content` (at least one). Returns the updated `{ note }` |
| `DELETE` | `/api/v1/notes/:id` | `204` | Deletes the note |

Limits: request body 256 KiB (`413` above that), title 120 characters, content 50,000 characters, 200 notes per user. CORS allows `PATCH`.

## Client

- **Tab**: `src/app/(tabs)/notes.tsx`, registered in `components/app-tabs.tsx` and `app-tabs.web.tsx`. Pull to refresh, empty/error states, "+" creates a note and opens it.
- **Page**: `src/app/note/[id].tsx`, in the signed-in `<Stack.Protected>` group. Opens in Read mode (Edit mode for an empty note).
  - Edit mode has a toolbar (bold, italic, heading cycle `#` → `##` → none, bullet) that inserts the Markdown markers around the selection or current line (`rich-text.ts`: `toggleInline`, `cycleHeading`, `toggleBullet`).
  - Autosaves 700 ms after the last edit, and again when leaving the screen. Saves are queued so they never overlap. A "Saving… / Saved / Not saved" label shows the state.
  - Delete is a two-tap confirm.
  - On web the caret is read directly from the textarea, because React Native Web does not report selection changes while typing.
- **State**: `src/store/notes-store.ts` (Zustand, in-memory) holds the list. `_layout.tsx` resets it when the session ends so one account's notes never show for the next.
- **HTTP**: `src/lib/notes-api.ts` reuses `authFetch` from `auth-api.ts`.

## Not in the MVP

Search, folders/tags, offline editing, sharing, pagination beyond 200 notes, and a true WYSIWYG editor (that would need a rich-text library; the Markdown subset can be migrated to one later).
