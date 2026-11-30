import { describe, expect, it } from 'vitest';
import type { PagePreset } from '@/lib/ipc';
import { DEFAULT_FINITE_PRESET, finiteCanvasPresetOptions } from './finite-canvas-presets';

function preset(id: string, name: string, category: PagePreset['category'], size_label: string): PagePreset {
  return { id, name, category, size_label, width: 800, height: 1100, orientation: 'portrait', is_builtin: true, sort_order: 1, created_at: 0 };
}

describe('finite canvas size choices', () => {
  it('keeps only A4 Portrait and ratios, preserving IDs and oriented ratio labels', () => {
    const presets = [
      preset('a4-portrait', 'A4 Portrait', 'paper', '210 x 297 mm'),
      preset('a4-landscape', 'A4 Landscape', 'paper', '297 x 210 mm'),
      preset('a5-portrait', 'A5 Portrait', 'paper', '148 x 210 mm'),
      preset('letter-portrait', 'Letter Portrait', 'paper', '8.5 x 11 in'),
      preset('ratio-16x9-landscape', '16:9 Landscape', 'ratio', '16:9'),
      preset('ratio-16x9-portrait', '16:9 Portrait', 'ratio', '9:16'),
      preset('ratio-1x1-square', '1:1 Square', 'ratio', '1:1'),
    ];
    expect(finiteCanvasPresetOptions(presets)).toEqual([
      { id: 'a4-portrait', label: 'A4 Portrait' },
      { id: 'ratio-16x9-landscape', label: '16:9' },
      { id: 'ratio-16x9-portrait', label: '9:16' },
      { id: 'ratio-1x1-square', label: '1:1' },
    ]);
    expect(presets[5].name).toBe('16:9 Portrait');
  });

  it('keeps A4 available as the default while presets load or fail', () => {
    expect(finiteCanvasPresetOptions([])).toEqual([{ id: DEFAULT_FINITE_PRESET, label: 'A4 Portrait' }]);
  });
});
