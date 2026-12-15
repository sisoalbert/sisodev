-- Multi-page canvas notes. `format` says how `content` is encoded:
--   'markdown'  : the original Markdown subset (0003_notes.sql)
--   'canvas_v1' : a versioned JSON document of pages, each with a keyboard text layer and pen
--                 strokes as compact [x, y, pressure] tuples (docs/notes.md, "Canvas format")
-- `preview` is plain text for the notes list, written on every save, because the first
-- characters of a canvas JSON document are not readable text.
ALTER TABLE notes ADD COLUMN format TEXT NOT NULL DEFAULT 'markdown';
ALTER TABLE notes ADD COLUMN preview TEXT NOT NULL DEFAULT '';

UPDATE notes SET preview = substr(content, 1, 200);
