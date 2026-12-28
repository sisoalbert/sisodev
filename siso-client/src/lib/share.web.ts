import { noteFileName, noteFileText, photoFileName } from '@/lib/share-files';

/**
 * Sharing on the web: the browser's share sheet where there is one, otherwise a download.
 * `expo-sharing` cannot share local files on the web, so this uses the Web Share API directly.
 */
export const canShareText =
  typeof navigator !== 'undefined' && typeof navigator.share === 'function';

async function share(data: ShareData): Promise<void> {
  try {
    await navigator.share(data);
  } catch (error) {
    // The person closed the sheet.
    if (error instanceof DOMException && error.name === 'AbortError') return;
    throw error;
  }
}

async function shareOrDownload(file: File): Promise<void> {
  if (canShareText && navigator.canShare?.({ files: [file] })) {
    await share({ files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function shareText(text: string): Promise<void> {
  if (canShareText) await share({ text });
}

export async function shareNote(title: string, text: string): Promise<void> {
  await shareOrDownload(
    new File([noteFileText(title, text)], noteFileName(title), { type: 'text/plain' })
  );
}

export async function sharePhoto(uri: string, mime: string): Promise<void> {
  const blob = await (await fetch(uri)).blob();
  await shareOrDownload(new File([blob], photoFileName(mime), { type: mime }));
}
