import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLibraryIcons } from './icon-tools';
import { executeAiTool, type AiExecutorDeps } from './executors';
import { buildIconSvg, loadIconSet } from '@/features/canvas/icon-finder/icon-data';

vi.mock('@/features/canvas/icon-finder/icon-data', () => ({
  loadIconSet: vi.fn(),
  buildIconSvg: vi.fn(),
}));

const deps = () =>
  ({
    editor: { run: (fn: () => void) => fn(), createShape: vi.fn() },
    readOnly: () => false,
  }) as unknown as AiExecutorDeps;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadIconSet).mockResolvedValue({ prefix: 'lucide', icons: {} });
  vi.mocked(buildIconSvg).mockReturnValue({ svg: '<svg/>', ratio: 1 });
});

describe('library icon tools', () => {
  it('groups artwork loads by collection and returns geometry without SVG', async () => {
    const d = deps();
    const result = await executeAiTool(d, 'create_icons', {
      icons: [
        { icon: 'lucide:house', x: 10, y: 20 },
        { icon: 'lucide:star', x: 90, y: 20, width: 32 },
      ],
    });
    expect(loadIconSet).toHaveBeenCalledExactlyOnceWith('lucide', ['house', 'star']);
    expect(d.editor.createShape).toHaveBeenCalledTimes(2);
    expect(d.editor.createShape).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'icon',
        x: 10,
        y: 20,
        props: expect.objectContaining({ prefix: 'lucide', name: 'house', w: 56, h: 56 }),
      }),
    );
    expect(JSON.stringify(result)).not.toContain('svg');
  });

  it.each([
    [],
    Array(25).fill({ icon: 'lucide:house', x: 0, y: 0 }),
    [{ icon: '../house', x: 0, y: 0 }],
    [{ icon: 'lucide:house', x: NaN, y: 0 }],
    [{ icon: 'lucide:house', x: 0, y: 0, width: 513 }],
    [{ icon: 'lucide:house', y: 0 }],
  ])('rejects invalid batches before fetching: %j', async (icons) => {
    await expect(createLibraryIcons(deps(), { icons })).rejects.toThrow();
    expect(loadIconSet).not.toHaveBeenCalled();
  });

  it('does not partially create a batch with missing artwork', async () => {
    const d = deps();
    vi.mocked(buildIconSvg)
      .mockReturnValueOnce({ svg: '<svg/>', ratio: 1 })
      .mockReturnValueOnce(null);
    await expect(
      createLibraryIcons(d, {
        icons: [
          { icon: 'lucide:house', x: 0, y: 0 },
          { icon: 'lucide:missing', x: 70, y: 0 },
        ],
      }),
    ).rejects.toThrow('unavailable');
    expect(d.editor.createShape).not.toHaveBeenCalled();
  });

  it('rejects creation in view mode without fetching artwork', async () => {
    await expect(
      executeAiTool({ ...deps(), readOnly: () => true }, 'create_icons', {
        icons: [{ icon: 'lucide:house', x: 0, y: 0 }],
      }),
    ).rejects.toThrow('view mode');
    expect(loadIconSet).not.toHaveBeenCalled();
  });
});
