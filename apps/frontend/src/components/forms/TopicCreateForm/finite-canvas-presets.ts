import type { PagePreset } from '@/lib/ipc';

export const DEFAULT_FINITE_PRESET = 'a4-portrait';

/** Curate creation choices without changing stored presets or existing topics.
 * size_label contains the actual oriented ratio (e.g. 9:16), whereas older
 * preset names describe it as "16:9 Portrait". Keep the original preset IDs. */
export function finiteCanvasPresetOptions(presets: PagePreset[]) {
  return [
    { id: DEFAULT_FINITE_PRESET, label: 'A4 Portrait' },
    ...presets.filter((preset) => preset.category === 'ratio')
      .map((preset) => ({ id: preset.id, label: preset.size_label })),
  ];
}
