/**
 * Recordings of voice messages on this device (native: files in the cache folder, which the system
 * may clear; they are downloaded again when played). Keys come from `voiceFileKey`. The web version
 * (`voice-files.web.ts`) has the same functions on top of Blobs in memory.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';

const EXTENSIONS: Record<string, string> = {
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
};

const folder = () => new Directory(Paths.cache, 'voice-messages');
const files = new Map<string, string>();

/** Remembers where the recording just made (or downloaded) is. */
export function rememberVoiceFile(key: string, uri: string): void {
  files.set(key, uri);
}

export function voiceFileUri(key: string): string | null {
  const uri = files.get(key);
  return uri && new File(uri).exists ? uri : null;
}

/** Stores a downloaded recording and returns a URI the player can open. */
export async function saveVoiceFile(key: string, response: Response): Promise<string> {
  const mime = response.headers.get('Content-Type')?.split(';')[0] ?? '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  const directory = folder();
  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }
  // The player needs the extension to pick a decoder.
  const file = new File(directory, `${key}.${EXTENSIONS[mime] ?? 'm4a'}`);
  file.create({ overwrite: true, intermediates: true });
  file.write(bytes);
  files.set(key, file.uri);
  return file.uri;
}

export async function uploadVoice(
  url: string,
  headers: Record<string, string>,
  uri: string
): Promise<Response> {
  return (await expoFetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: new File(uri),
  })) as unknown as Response;
}

export function forgetVoiceFile(key: string): void {
  const uri = files.get(key);
  files.delete(key);
  try {
    if (uri) new File(uri).delete();
  } catch {
    // Already gone.
  }
}

/** On sign-out: the next person on this device must not find them. */
export function clearVoiceFiles(): void {
  for (const key of [...files.keys()]) {
    forgetVoiceFile(key);
  }
  try {
    const directory = folder();
    if (directory.exists) directory.delete();
  } catch {
    // The system clears the cache folder itself in the end.
  }
}

/** Unsent takes are deleted by the chat library itself on native. */
export const discardRecording: ((uri: string) => void) | undefined = undefined;
