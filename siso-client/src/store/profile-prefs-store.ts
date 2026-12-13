import { create } from 'zustand';

import { getStorageItemAsync, setStorageItemAsync } from '@/hooks/use-storage-state';

export const AVATAR_ACCENTS = [
  { key: 'violet', label: 'Violet', color: '#8B5CF6' },
  { key: 'blue', label: 'Blue', color: '#3B82F6' },
  { key: 'green', label: 'Green', color: '#22C55E' },
  { key: 'amber', label: 'Amber', color: '#F59E0B' },
  { key: 'pink', label: 'Pink', color: '#EC4899' },
  { key: 'red', label: 'Red', color: '#EF4444' },
] as const;

export type AvatarAccentKey = (typeof AVATAR_ACCENTS)[number]['key'];

const STORAGE_KEY = 'siso:avatar-accent';
const DEFAULT_ACCENT: AvatarAccentKey = 'violet';

function isAccentKey(value: string | null): value is AvatarAccentKey {
  return AVATAR_ACCENTS.some((accent) => accent.key === value);
}

type ProfilePrefsState = {
  accent: AvatarAccentKey;
  setAccent: (accent: AvatarAccentKey) => void;
};

/** Device-local profile preferences (the avatar badge color). Not synced to the backend. */
export const useProfilePrefsStore = create<ProfilePrefsState>((set) => ({
  accent: DEFAULT_ACCENT,
  setAccent: (accent) => {
    set({ accent });
    void setStorageItemAsync(STORAGE_KEY, accent);
  },
}));

void getStorageItemAsync(STORAGE_KEY).then((stored) => {
  if (isAccentKey(stored)) {
    useProfilePrefsStore.setState({ accent: stored });
  }
});

export function useAvatarAccentColor(): string {
  const accent = useProfilePrefsStore((state) => state.accent);
  return AVATAR_ACCENTS.find((item) => item.key === accent)?.color ?? AVATAR_ACCENTS[0].color;
}
