import { expect, test } from '@playwright/test';

test('halves sheet spacing while preserving saved content positions within each page', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { mountCanvas } = await import('/tests/browser/canvas-fixture.tsx');
    const { reflowSheetGap, SHEET_GAP } = await import('/src/features/canvas/sheet-layout.ts');
    const editor = await mountCanvas();
    const pageId = editor.getCurrentPageId();
    editor.createShapes([
      { id: 'shape:first-sheet', type: 'geo', x: 50, y: 100, props: { w: 100, h: 100 } },
      { id: 'shape:second-sheet', type: 'geo', x: 50, y: 1140, props: { w: 100, h: 100 } },
      { id: 'shape:third-sheet', type: 'geo', x: 50, y: 2180, props: { w: 100, h: 100 } },
    ]);
    const changed = reflowSheetGap(editor, pageId, 1000, 3);
    const first = editor.getShape('shape:first-sheet').y;
    const second = editor.getShape('shape:second-sheet').y;
    const third = editor.getShape('shape:third-sheet').y;
    const repeated = reflowSheetGap(editor, pageId, 1000, 3);
    return { gap: SHEET_GAP, changed, repeated, first, second, third, meta: editor.getPage(pageId).meta.oortSheetGap };
  });
  expect(result).toEqual({ gap: 20, changed: true, repeated: false, first: 100, second: 1120, third: 2140, meta: 20 });
});
