/**
 * Web only: Cmd/Ctrl-click opens a link inside a note editor. A plain click only places the
 * caret, as in any text editor. Links drawn by the editor are `span.enrm-link[data-url]`; a bare
 * URL is found from the text under the pointer.
 */
import { urlAtOffset } from '@/lib/links';
import { openLink } from '@/lib/open-link';

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

function bareUrlAt(x: number, y: number): string | null {
  const doc = document as CaretDocument;
  let node: Node | null | undefined;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    node = position?.offsetNode;
    offset = position?.offset ?? 0;
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    node = range?.startContainer;
    offset = range?.startOffset ?? 0;
  }
  return node && node.nodeType === Node.TEXT_NODE ? urlAtOffset(node.textContent ?? '', offset) : null;
}

let installed = 0;
let remove: (() => void) | null = null;

/** Starts listening (once, however many editors ask); the returned function stops it. */
export function installModifierLinkClick(): () => void {
  if (installed === 0) {
    const onClick = (event: MouseEvent) => {
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('.enrm-input')) {
        return;
      }
      const url =
        target.closest('.enrm-link')?.getAttribute('data-url') ?? bareUrlAt(event.clientX, event.clientY);
      if (url && openLink(url)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('click', onClick, true);
    remove = () => document.removeEventListener('click', onClick, true);
  }
  installed += 1;
  return () => {
    installed -= 1;
    if (installed === 0) {
      remove?.();
      remove = null;
    }
  };
}
