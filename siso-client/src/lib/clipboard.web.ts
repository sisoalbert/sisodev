function fallbackCopyText(text: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    document.execCommand('copy');
  } catch {
    // Ignore unsupported copy command.
  } finally {
    document.body.removeChild(textarea);
  }
}

export function copyTextToClipboard(text: string): void {
  if (!text) {
    return;
  }
  const webClipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (webClipboard?.writeText) {
    void webClipboard.writeText(text).catch(() => {
      fallbackCopyText(text);
    });
    return;
  }
  fallbackCopyText(text);
}
