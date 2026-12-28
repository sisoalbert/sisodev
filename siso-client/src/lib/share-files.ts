/** File names for shared notes and photos, used by both `share.ts` and `share.web.ts`. */

const MAX_NAME_LENGTH = 60;

/** The note's title as a safe file name, e.g. "Shopping list.txt". */
export function noteFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|#%\p{C}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '')
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  return `${name || 'Note'}.txt`;
}

export function photoFileName(mime: string): string {
  const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  return `photo.${extension}`;
}

/** The title on its own line above the text. */
export function noteFileText(title: string, text: string): string {
  const heading = title.trim();
  return heading ? `${heading}\n\n${text}` : text;
}
