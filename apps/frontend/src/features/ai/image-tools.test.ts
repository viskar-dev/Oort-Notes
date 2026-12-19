import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaHelpers } from 'tldraw';
import { imageGeneration, clearImageJobs } from './image-tools';
import { useAiGhostStore } from './ghost-store';
import type { AiExecutorDeps } from './executors';

vi.mock('tldraw', async (importOriginal) => ({
  ...(await importOriginal<typeof import('tldraw')>()),
  MediaHelpers: { getImageAndDimensions: vi.fn() },
}));

function deps(): AiExecutorDeps {
  return {
    editor: {
      run: (fn: () => void) => fn(),
      getCurrentPageShapeIds: () => new Set(),
      getCurrentPageId: () => 'page:test',
      createAssets: vi.fn(),
      createShape: vi.fn(),
      getShape: vi.fn(),
      getShapePageBounds: vi.fn(),
    },
    context: () => ({ canvas_type: 'page', page: { width: 600, height: 800, count: 2, gap: 40 } }),
    readOnly: () => false,
  } as unknown as AiExecutorDeps;
}
const slot = { prompt: 'test illustration', x: 40, y: 40, width: 200, height: 200 };
const prepare = (d: AiExecutorDeps, images = [slot]) =>
  imageGeneration(d, { job: 'test', stage: 'prepare', images });
const complete = (d: AiExecutorDeps) =>
  imageGeneration(d, {
    job: 'test',
    stage: 'complete',
    index: 0,
    mime: 'image/png',
    base64: 'cG5n',
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(MediaHelpers.getImageAndDimensions).mockResolvedValue({
    w: 1024,
    h: 512,
    image: {} as HTMLImageElement,
  });
});
afterEach(() => {
  clearImageJobs(null);
  useAiGhostStore.getState().clear();
});

describe('image generation canvas lifecycle', () => {
  it('shows a generation ghost, inserts a native asset and preserves aspect ratio', async () => {
    const d = deps();
    await prepare(d);
    expect(useAiGhostStore.getState().ghosts[0].label).toContain('Generating image 1 of 1');
    const result = await complete(d);
    expect(result).toMatchObject({ x: 40, y: 90, w: 200, h: 100 });
    expect(d.editor.createAssets).toHaveBeenCalledWith([
      expect.objectContaining({
        type: 'image',
        props: expect.objectContaining({ src: 'data:image/png;base64,cG5n', w: 1024, h: 512 }),
      }),
    ]);
    expect(d.editor.createShape).toHaveBeenCalledWith(expect.objectContaining({ type: 'image' }));
    expect(useAiGhostStore.getState().ghosts).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain('base64');
    await expect(complete(d)).rejects.toThrow('repeated');
  });

  it('rejects more than five images and invalid page placement before generation', async () => {
    await expect(prepare(deps(), Array(6).fill(slot))).rejects.toThrow('1–5');
    await expect(prepare(deps(), [{ ...slot, x: 0 }])).rejects.toThrow('margins');
    await expect(prepare(deps(), [{ ...slot, y: 790 }])).rejects.toThrow('margins');
    await expect(prepare(deps(), [{ ...slot, x: Infinity }])).rejects.toThrow('bounds');
    expect(useAiGhostStore.getState().ghosts).toHaveLength(0);
  });

  it('rejects overlapping generated slots and existing content', async () => {
    await expect(prepare(deps(), [slot, slot])).rejects.toThrow('overlap');
    const d = deps();
    vi.spyOn(d.editor, 'getCurrentPageShapeIds').mockReturnValue(new Set(['shape:a' as never]));
    vi.mocked(d.editor.getShapePageBounds).mockReturnValue({ x: 50, y: 50, w: 20, h: 20 } as never);
    await expect(prepare(d)).rejects.toThrow('overlap');
  });

  it('rejects view mode and a different editor', async () => {
    await expect(prepare({ ...deps(), readOnly: () => true })).rejects.toThrow('view mode');
    await prepare(deps());
    await expect(complete(deps())).rejects.toThrow('no longer available');
  });

  it('removes placeholders when a batch fails or its canvas closes', async () => {
    const d = deps();
    await prepare(d);
    await imageGeneration(d, { job: 'test', stage: 'failed', index: 0 });
    expect(useAiGhostStore.getState().ghosts).toHaveLength(0);
    clearImageJobs(d.editor);
    await expect(complete(d)).rejects.toThrow('no longer available');
    expect(d.editor.createShape).not.toHaveBeenCalled();
  });

  it('rechecks editor ownership after image decoding', async () => {
    const d = deps();
    await prepare(d);
    vi.mocked(MediaHelpers.getImageAndDimensions).mockImplementationOnce(async () => {
      clearImageJobs(d.editor);
      return { w: 100, h: 100, image: {} as HTMLImageElement };
    });
    await expect(complete(d)).rejects.toThrow('closed');
    expect(d.editor.createShape).not.toHaveBeenCalled();
  });

  it('protects space reserved by another pending batch', async () => {
    const d = deps();
    await prepare(d);
    await expect(
      imageGeneration(d, { job: 'other', stage: 'prepare', images: [slot] }),
    ).rejects.toThrow('reserved');
    await expect(
      imageGeneration({ ...d, readOnly: () => true }, { job: 'test', stage: 'check', index: 0 }),
    ).rejects.toThrow('view mode');
  });

  it('pins both the placeholder and completion to the originating page', async () => {
    const d = deps();
    await prepare(d);
    expect(useAiGhostStore.getState().ghosts[0]).toMatchObject({ purpose: 'image', pageId: 'page:test' });
    vi.spyOn(d.editor, 'getCurrentPageId').mockReturnValue('page:other' as never);
    await expect(complete(d)).rejects.toThrow('page is no longer available');
    expect(d.editor.createShape).not.toHaveBeenCalled();
  });
});
