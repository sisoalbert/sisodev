# Links in notes

A link is ordinary Markdown, `[text](url)`, stored in the page's `markdown`. The plain-text mirror (`text`, used for the list preview, the AI summary and old apps) keeps just the words, so nothing server-side changed.

## What a person can do

| | Native (iOS, Android) | Web |
| --- | --- | --- |
| Add a link | Select text and tap the **Link** button in the format row (chain icon). The card asks only for the address. With nothing selected it also asks for the text to show and inserts it at the caret. | Same card and flow. |
| Edit, open or remove a link | Put the caret in a link: the Link button lights up and opens **Edit link** with Open, Remove link, Cancel and Save. | Same. |
| Typed or pasted URL | The native editor styles it as a link as you type it. | Stays plain text in the editor (the web editor has no auto-link). |
| Open a link while editing | Use Open on the Edit link card. | **Cmd/Ctrl-click** a link or a bare URL (a plain click only places the caret). |
| Reading mode | Every link and every bare `https://…` / `www.…` URL is tappable. | Same (a real `<a>`). |

Addresses are checked by `normalizeUrl` (`lib/links.ts`): `example.com` becomes `https://example.com`, an email address becomes `mailto:`, and only `http`, `https`, `mailto` and `tel` are accepted. `javascript:`, `data:` and every other scheme are refused, both when adding a link and when opening one (`lib/open-link.ts`), so a note, including one synced from another device, can never run code through a link.

## How it works

- **Reading mode** draws each text segment with `EnrichedMarkdownText` (`components/notes/read-only-text.tsx`) instead of the editor. It uses the same font size, line height and heading sizes, so the text lands where it does in the editor and page ink stays aligned. `linkRecognition` (`URL_PATTERN`) makes bare URLs tappable without changing the stored Markdown. The parser flags (`EDITOR_FLAGS`) match the editor's: strikethrough and underline are on, LaTeX is off, and single line breaks and blank lines are kept. Agent notes pass `variant="document"` to be read as ordinary Markdown (with strikethrough).
- **The editor wrapper** (`components/notes/rich-page-editor.tsx`) gives every platform the same three actions, `applyLink`, `editLink` and `unlink`:
  - Native uses the editor's own `setLink`, `insertLink` and `removeLink`.
  - The web editor renders `[text](url)` links but has no link commands (`react-native-enriched-markdown` 1.2.0 lists them as not implemented on web). The wrapper puts a private marker where the text goes (`insertText` replaces the selection), reads the Markdown, swaps the marker for `[text](url)` (or rewrites/removes the existing link by its address) and loads the result back with `setValue`.
- **The card** (`components/notes/link-sheet.tsx`) is opened by the note screen. The selection is read when the card opens, because the card takes the focus (web forgets its selection; native keeps it).
- **Web Cmd/Ctrl-click** (`lib/web-link-click.ts`) is one document-level listener shared by all editors. Links are `span.enrm-link[data-url]`; a bare URL is found from the text under the pointer.

## Known limits

- The web editor does not auto-link what you type; use the Link button, or read the note in reading mode.
- After adding a link on web the caret jumps to the end of the text segment (the editor is reloaded with the new Markdown).
- On web, editing or removing a link finds it by its address, so two links with the same address are changed one at a time, first one first.
- A bare URL split by formatting (for example half bold) is only recognised in the part before the break.
- Checked on web and the iOS simulator. Android uses the same library calls but has not been run.
