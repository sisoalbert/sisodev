import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform, Share } from 'react-native';

import { noteFileName, noteFileText, photoFileName } from '@/lib/share-files';

/**
 * The system share sheet. `expo-sharing` only shares files, so notes and photos go through it and
 * a chat message, which is plain text, uses React Native's own `Share`. Closing the sheet without
 * sharing is not an error. The web version is `share.web.ts`.
 */
export const canShareText = true;

/** iOS will not open the sheet over a menu that is still closing. */
const MENU_DISMISS_MS = 450;

async function waitForMenu(): Promise<void> {
  if (Platform.OS === 'ios') {
    await new Promise((resolve) => setTimeout(resolve, MENU_DISMISS_MS));
  }
}

/** Only one sheet can be open, and its file must stay until it closes. */
let sharing = false;

/** Writes a file into an emptied cache folder with `prepare`, then opens the sheet for it. */
async function shareFile(
  name: string,
  mimeType: string,
  prepare: (file: File) => Promise<void> | void
): Promise<void> {
  if (sharing) return;
  sharing = true;
  try {
    if (!(await Sharing.isAvailableAsync())) {
      throw new Error('Sharing is not available on this device');
    }
    const folder = new Directory(Paths.cache, 'shared');
    if (folder.exists) {
      folder.delete();
    }
    folder.create({ intermediates: true, idempotent: true });
    const file = new File(folder, name);
    await prepare(file);
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: name });
  } finally {
    sharing = false;
  }
}

/** Shares a chat message from its menu. */
export async function shareText(text: string): Promise<void> {
  await waitForMenu();
  await Share.share({ message: text });
}

/** Shares a note's typed text as a .txt file, from the note's menu. */
export async function shareNote(title: string, text: string): Promise<void> {
  await waitForMenu();
  await shareFile(noteFileName(title), 'text/plain', (file) => {
    file.create({ overwrite: true });
    file.write(noteFileText(title, text));
  });
}

/** Shares a note photo. The stored copy has no file extension, which other apps need. */
export async function sharePhoto(uri: string, mime: string): Promise<void> {
  await shareFile(photoFileName(mime), mime, async (file) => {
    await new File(uri).copy(file, { overwrite: true });
  });
}
