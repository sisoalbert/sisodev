import { create } from 'zustand';

import { notePreview } from '@/lib/canvas-note';
import {
  createNote,
  deleteNote,
  listNotes,
  type Note,
  type NoteInput,
  type NoteSummary,
} from '@/lib/notes-api';

type Status = 'idle' | 'loading' | 'ready' | 'error';

type NotesState = {
  notes: NoteSummary[];
  status: Status;
  error: string | null;
  load: (token: string) => Promise<void>;
  create: (token: string, input?: NoteInput) => Promise<Note>;
  remove: (token: string, id: string) => Promise<void>;
  /** Mirrors a saved note into the list (title, preview, order) without refetching. */
  applySaved: (note: Note) => void;
  reset: () => void;
};

function summarize(note: Note): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    preview: notePreview(note.content, note.format),
    format: note.format,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

export const useNotesStore = create<NotesState>((set) => ({
  notes: [],
  status: 'idle',
  error: null,

  load: async (token) => {
    set((state) => ({ status: state.notes.length > 0 ? state.status : 'loading', error: null }));
    try {
      const loaded = await listNotes(token);
      // The editor saves as it closes, just as the list loads again, so the list can be older than
      // a save that has already been applied.
      set((state) => {
        const known = new Map(state.notes.map((note) => [note.id, note]));
        const notes = loaded.map((note) => {
          const current = known.get(note.id);
          return current && current.updatedAt > note.updatedAt ? current : note;
        });
        return { notes, status: 'ready', error: null };
      });
    } catch (error) {
      set({ status: 'error', error: errorMessage(error) });
    }
  },

  create: async (token, input) => {
    const note = await createNote(token, input);
    set((state) => ({ notes: [summarize(note), ...state.notes], status: 'ready' }));
    return note;
  },

  remove: async (token, id) => {
    await deleteNote(token, id);
    set((state) => ({ notes: state.notes.filter((note) => note.id !== id) }));
  },

  applySaved: (note) =>
    set((state) => ({
      notes: [summarize(note), ...state.notes.filter((item) => item.id !== note.id)],
    })),

  reset: () => set({ notes: [], status: 'idle', error: null }),
}));
