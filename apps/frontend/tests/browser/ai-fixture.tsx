import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { Editor } from 'tldraw';
import { mountCanvas } from './canvas-fixture';
import { AiGhostLayer } from '../../src/features/ai/components/ai-ghost-layer';
import { AiCanvasPrompt } from '../../src/features/ai/components/ai-canvas-prompt';
import { AiBusyPill } from '../../src/features/ai/components/ai-busy-pill';
import { AiChatPanel } from '../../src/features/ai/components/ai-chat-panel';
import { useAiStore } from '../../src/features/ai/ai-store';
import { useAiCanvasPromptStore } from '../../src/features/ai/canvas-prompt-store';
import { useAiGhostStore } from '../../src/features/ai/ghost-store';
import { useAiBusyStore } from '../../src/features/ai/busy-store';

declare global {
  interface Window {
    __aiTest: {
      ready(): void;
      capture(x: number, y: number): void;
      finish(): void;
      image(x?: number, y?: number): void;
      chat(state: Partial<ReturnType<typeof useAiStore.getState>>): void;
      ghost(): ReturnType<typeof useAiGhostStore.getState>['ghosts'][number];
    };
  }
}

/** All model/provider traffic is replaced at the store boundary. No paid
 * inference or native tools are called by these browser lifecycle tests. */
export async function mountAiFixture() {
  const editor = await mountCanvas();
  let canvasHost = editor.getContainer();
  while (canvasHost.parentElement && canvasHost.parentElement !== document.body) canvasHost = canvasHost.parentElement;
  canvasHost.style.zIndex = '10';
  window.__testEditor = editor;
  let available: Editor | null = null;
  const getEditor = () => available;
  let finishTurn = () => {};
  useAiGhostStore.getState().clear();
  useAiCanvasPromptStore.getState().close();
  useAiBusyStore.setState({ calls: 0 });
  useAiStore.setState({ open: false, busy: false, events: [], error: null, streamingText: '', streamingReasoning: '', stopRequested: false,
    send: async (text) => {
      useAiStore.setState({ busy: true, events: [{ kind: 'user', text }] });
      await new Promise<void>((resolve) => { finishTurn = resolve; });
      useAiStore.setState({ busy: false, events: [
        ...useAiStore.getState().events,
        { kind: 'agent', role: 'tool', tool: 'create_shapes', ok: true, text: '{}', image_base64: null },
      ] });
    },
  });
  const container = document.createElement('div');
  Object.assign(container.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '10000' });
  document.body.append(container);
  createRoot(container).render(<MemoryRouter>
    <AiGhostLayer getEditor={getEditor} />
    <AiCanvasPrompt getEditor={getEditor} />
    <AiBusyPill />
    <AiChatPanel />
  </MemoryRouter>);
  window.__aiTest = {
    ready: () => { available = editor; },
    capture: (x, y) => {
      useAiCanvasPromptStore.getState().capture(editor, x, y);
      useAiCanvasPromptStore.getState().openPrompt();
    },
    finish: () => { useAiGhostStore.getState().clear(); finishTurn(); },
    image: (x = 150, y = 120) => {
      useAiGhostStore.getState().push([{ x, y, w: 300, h: 180, purpose: 'image', pageId: editor.getCurrentPageId(), label: 'Generating image 1 of 1…' }]);
      useAiBusyStore.setState({ calls: 1 });
    },
    chat: (state) => useAiStore.setState(state),
    ghost: () => useAiGhostStore.getState().ghosts[0],
  };
}
