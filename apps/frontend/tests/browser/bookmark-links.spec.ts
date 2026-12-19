import { expect, test } from '@playwright/test';

test('desktop preview URL and open-arrow use the system-browser adapter, not webview navigation', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountCanvas } = await import('/tests/browser/canvas-fixture.tsx');
    const { registerBookmarkLinks } = await import('/src/features/canvas/bookmarks/bookmark-links.ts');
    const editor = await mountCanvas();
    window.__openedWebsites = [];
    registerBookmarkLinks(editor, { desktop: true, open: async (url: string) => { window.__openedWebsites.push(url); } });
    editor.createAssets([{ id: 'asset:click-preview', typeName: 'asset', type: 'bookmark', meta: {},
      props: { src: 'https://example.com/', title: 'Example page', description: 'A website', favicon: '',
        image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1cAAAAASUVORK5CYII=' } }]);
    editor.createShape({ id: 'shape:click-preview', type: 'bookmark', x: 100, y: 100,
      props: { url: 'https://example.com/', assetId: 'asset:click-preview' } });
  });
  const url = page.locator('.tl-bookmark__link');
  await url.click();
  await page.locator('.tl-bookmark__container .tl-hyperlink-button').click();
  await expect.poll(() => page.evaluate(() => window.__openedWebsites.length)).toBe(2);
  await url.click({ modifiers: ['Shift'] });
  await page.locator('.tl-bookmark__heading').click();
  expect(await page.evaluate(() => window.__openedWebsites.length)).toBe(2);
  await url.focus();
  await url.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__openedWebsites)).toEqual([
    'https://example.com/', 'https://example.com/', 'https://example.com/',
  ]);
  expect(page.url()).toBe('http://localhost:1422/');
});

test('web previews retain ordinary new-tab behavior', async ({ page, context }) => {
  await context.route('https://example.com/**', (route) => route.fulfill({ body: 'Example website' }));
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountCanvas } = await import('/tests/browser/canvas-fixture.tsx');
    const { registerBookmarkLinks } = await import('/src/features/canvas/bookmarks/bookmark-links.ts');
    const editor = await mountCanvas();
    registerBookmarkLinks(editor, { desktop: false });
    editor.createShape({ id: 'shape:web-preview', type: 'bookmark', x: 100, y: 100,
      props: { url: 'https://example.com/' } });
  });
  const opened = page.waitForEvent('popup');
  await page.locator('.tl-bookmark__link').click();
  const popup = await opened;
  await popup.waitForURL('https://example.com/');
  await popup.close();
  expect(page.url()).toBe('http://localhost:1422/');
});
