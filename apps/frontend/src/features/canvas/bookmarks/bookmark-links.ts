import { isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import type { Editor } from 'tldraw';
import { openWebsiteInBrowser } from '@/lib/external-url';

interface BookmarkLinkOptions {
  desktop?: boolean;
  open?: (url: string) => Promise<void>;
}

/** Retain tldraw's anchors (and keyboard accessibility) but send desktop
 * navigation to the system browser. The rest of the card remains selectable
 * and draggable. In a web browser, leave native new-tab behavior untouched. */
export function registerBookmarkLinks(
  editor: Editor,
  { desktop = isTauri(), open = openWebsiteInBrowser }: BookmarkLinkOptions = {},
): () => void {
  if (!desktop) return () => {};
  const container = editor.getContainer();
  const handle = (event: MouseEvent) => {
    if ((event.type === 'click' && event.button !== 0)
      || (event.type === 'auxclick' && event.button !== 1)) return;
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
    if (!anchor?.closest('.tl-bookmark__container')) return;
    // Prevent both webview navigation and a second native anchor action.
    event.preventDefault();
    if (event.shiftKey) return; // tldraw uses Shift for multi-selection.
    event.stopPropagation();
    void open(anchor.href).catch(() => toast.error('Could not open the website in your browser.'));
  };
  container.addEventListener('click', handle, true);
  container.addEventListener('auxclick', handle, true);
  return () => {
    container.removeEventListener('click', handle, true);
    container.removeEventListener('auxclick', handle, true);
  };
}
