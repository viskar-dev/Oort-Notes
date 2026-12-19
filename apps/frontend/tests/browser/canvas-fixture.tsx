import { createRoot } from 'react-dom/client';
import { Tldraw, type Editor } from 'tldraw';
import { getAssetUrls } from '@tldraw/assets/selfHosted';
import { SvgDiagramUtil } from '../../src/features/canvas/svg-diagram/svg-diagram-shape';
import 'tldraw/tldraw.css';

declare global {
  interface Window {
    __testEditor: Editor;
    __openedWebsites: string[];
  }
}

/** Exercise the real editor/store/render lifecycle, not a mocked Editor. */
export async function mountCanvas(): Promise<Editor> {
  const container = document.createElement('div');
  Object.assign(container.style, { position: 'fixed', inset: '0', zIndex: '9999' });
  document.body.append(container);
  return new Promise((resolve) => {
    createRoot(container).render(
      <Tldraw
        hideUi
        shapeUtils={[SvgDiagramUtil]}
        assetUrls={getAssetUrls({ baseUrl: '/tldraw-assets' })}
        onMount={(editor) => { resolve(editor); }}
      />,
    );
  });
}
