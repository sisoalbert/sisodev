import { create } from 'zustand';

import { type AgentNoteSummary, deleteAgentNote, listAgentNotes } from '@/lib/agent-notes-api';

type AgentNotesState = {
  notes: AgentNoteSummary[];
  /** Set when the last load failed; notes loaded before stay. */
  error: string | null;
  /** True once a load has finished, whether it worked or not. */
  loaded: boolean;
  load: (token: string) => Promise<void>;
  remove: (token: string, id: string) => Promise<void>;
  reset: () => void;
};

export const useAgentNotesStore = create<AgentNotesState>((set) => ({
  notes: [],
  error: null,
  loaded: false,

  load: async (token) => {
    try {
      set({ notes: await listAgentNotes(token), error: null, loaded: true });
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Something went wrong',
        loaded: true,
      });
    }
  },

  remove: async (token, id) => {
    await deleteAgentNote(token, id);
    set((state) => ({ notes: state.notes.filter((note) => note.id !== id) }));
  },

  reset: () => set({ notes: [], error: null, loaded: false }),
}));
