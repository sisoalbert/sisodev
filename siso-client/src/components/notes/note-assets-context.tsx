import { createContext, use } from 'react';

/** The note being edited, so a photo block knows which note's images it may download. */
export const NoteAssetsContext = createContext<{ noteId: string } | null>(null);

export function useNoteAssets(): { noteId: string } {
  const value = use(NoteAssetsContext);
  if (!value) {
    throw new Error('useNoteAssets must be used inside <NoteAssetsContext.Provider>');
  }
  return value;
}
