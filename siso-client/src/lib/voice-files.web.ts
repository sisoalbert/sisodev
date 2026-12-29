/** Web version of `voice-files.ts`: recordings are Blobs in memory, addressed by object URLs. */
import { AudioModule, RecordingPresets } from 'expo-audio';

/**
 * The chat library records with `new AudioModule.AudioRecorder()`, but expo-audio's web module
 * names that class `AudioRecorderWeb`, so without this alias every take in a browser fails.
 * Seen with react-native-chat 7.8.0 and expo-audio 58; remove it once the library handles web.
 */
const webAudio = AudioModule as unknown as Record<string, unknown>;
if (!webAudio.AudioRecorder && webAudio.AudioRecorderWeb) {
  webAudio.AudioRecorder = webAudio.AudioRecorderWeb;
}

/**
 * Browsers record WebM by default, which iPhones cannot play. The chat library records with this
 * preset, so where the browser can make AAC in MP4 (Chrome, Edge, Safari) ask for that instead;
 * others (Firefox) keep their own format.
 */
const PORTABLE_MIME = 'audio/mp4;codecs=mp4a.40.2';
if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(PORTABLE_MIME)) {
  RecordingPresets.HIGH_QUALITY.web = {
    ...RecordingPresets.HIGH_QUALITY.web,
    mimeType: PORTABLE_MIME,
  };
}

const urls = new Map<string, string>();

export function rememberVoiceFile(key: string, uri: string): void {
  urls.set(key, uri);
}

export function voiceFileUri(key: string): string | null {
  return urls.get(key) ?? null;
}

export async function saveVoiceFile(key: string, response: Response): Promise<string> {
  const url = URL.createObjectURL(await response.blob());
  urls.set(key, url);
  return url;
}

export async function uploadVoice(
  url: string,
  headers: Record<string, string>,
  uri: string
): Promise<Response> {
  const blob = await (await fetch(uri)).blob();
  return fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  });
}

export function forgetVoiceFile(key: string): void {
  const url = urls.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    urls.delete(key);
  }
}

export function clearVoiceFiles(): void {
  for (const key of [...urls.keys()]) {
    forgetVoiceFile(key);
  }
}

/** Frees a take that will not be sent. */
export const discardRecording: ((uri: string) => void) | undefined = (uri) =>
  URL.revokeObjectURL(uri);
