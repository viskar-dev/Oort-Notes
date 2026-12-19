import { useEffect, useReducer } from 'react';
import type { Editor } from 'tldraw';

/**
 * Re-render on camera moves (pan / zoom). Shared by canvas controls and AI overlays:
 * (the floating prompt after submit, the ghost glow cards) are positioned in
 * canvas coordinates but rendered as fixed-position HTML, so every camera
 * change must bump them to recompute their screen placement.
 *
 * Same camera-record filter the chapter canvas uses: `camera:` keys in the
 * session store's updated set.
 */
export function useCameraTick(getEditor: () => Editor | null): void {
  const [, bump] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    let disposed = false;
    let readyFrame = 0;
    let paintFrame = 0;
    let unlisten: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    const schedule = () => {
      if (disposed || paintFrame) return;
      paintFrame = requestAnimationFrame(() => { paintFrame = 0; if (!disposed) bump(); });
    };
    const attach = () => {
      if (disposed) return;
      const editor = getEditor();
      // Canvas data loads asynchronously. A one-shot effect here used to
      // see null and never subscribe, leaving placeholders stuck on screen.
      if (!editor || editor.isDisposed) {
        readyFrame = requestAnimationFrame(attach);
        return;
      }
      unlisten = editor.store.listen(({ changes }) => {
        if (Object.values(changes.updated).some(([, record]) =>
          record.typeName === 'camera' || record.typeName === 'instance')) schedule();
      }, { scope: 'session' });
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(schedule);
        observer.observe(editor.getContainer());
      }
      schedule();
    };
    attach();
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      disposed = true;
      cancelAnimationFrame(readyFrame);
      cancelAnimationFrame(paintFrame);
      observer?.disconnect();
      unlisten?.();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [getEditor, bump]);
}
