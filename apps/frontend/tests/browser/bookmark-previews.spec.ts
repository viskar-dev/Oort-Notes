import { expect, test } from '@playwright/test';

test('repairs saved broken previews and expands text-only cards in the real editor', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountCanvas } = await import('/tests/browser/canvas-fixture.tsx');
    const { registerBookmarkAssets } = await import('/src/features/canvas/bookmarks/bookmark-assets.ts');
    const editor = await mountCanvas();
    window.__testEditor = editor;
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1cAAAAASUVORK5CYII=';
    registerBookmarkAssets(editor, async () => ({ title: 'YouTube', description: 'A restored preview description', image: png, favicon: png }));
    // A snapshot arrives after onMount, as useChapterCanvas actually loads it.
    editor.createAssets([{ id: 'asset:old-preview', typeName: 'asset', type: 'bookmark',
      props: { src: 'https://www.youtube.com/', image: '', title: 'https://www.youtube.com/', description: '', favicon: '' }, meta: {} }]);
    editor.createShape({ id: 'shape:old-preview', type: 'bookmark', x: 100, y: 100,
      props: { url: 'https://www.youtube.com/', assetId: 'asset:old-preview' } });
  });
  await expect(page.locator('.tl-bookmark__heading')).toHaveText('YouTube');
  await expect(page.locator('.tl-bookmark__description')).toHaveText('A restored preview description');
  await expect(page.locator('.tl-bookmark__image')).toBeVisible();
  await expect.poll(() => page.locator('.tl-bookmark__image').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__testEditor.getShape('shape:old-preview')?.props.h)).toBe(320);
});
