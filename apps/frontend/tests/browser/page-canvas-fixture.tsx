import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Editor } from 'tldraw';
import { CanvasPage } from '../../src/pages/CanvasPage/CanvasPage';

declare global {
  interface Window { __editor?: Editor }
}

export function mountPageCanvas() {
  const container = document.createElement('div');
  Object.assign(container.style, { position: 'fixed', inset: '0', zIndex: '9999' });
  document.body.append(container);
  createRoot(container).render(<MemoryRouter initialEntries={['/chapters/layout-chapter?topic=layout-topic']}>
    <Routes><Route path="/chapters/:chapterId" element={<CanvasPage />} /></Routes>
  </MemoryRouter>);
}
