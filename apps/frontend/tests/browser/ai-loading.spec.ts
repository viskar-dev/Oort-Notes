import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const fixture = await import('/tests/browser/ai-fixture.tsx');
    await fixture.mountAiFixture();
  });
});

test('late editor readiness attaches camera tracking and image slots stay in canvas space', async ({ page }) => {
  await page.evaluate(() => window.__aiTest.image());
  await expect(page.getByTestId('ai-image-placeholder')).toHaveCount(0);
  await page.evaluate(() => window.__aiTest.ready());
  const image = page.getByTestId('ai-image-placeholder');
  await expect(image).toBeVisible();
  await page.evaluate(() => window.__testEditor.setCamera({ x: 70, y: 40, z: 1.5 }));
  await expect.poll(async () => {
    const box = await image.boundingBox();
    const expected = await page.evaluate(() => {
      const point = window.__testEditor.pageToScreen({ x: 150, y: 120 });
      return [point.x, point.y, 300 * window.__testEditor.getZoomLevel(), 180 * window.__testEditor.getZoomLevel()].map(Math.round);
    });
    return !!box && JSON.stringify([box.x, box.y, box.width, box.height].map(Math.round)) === JSON.stringify(expected);
  }).toBe(true);
  expect(await page.evaluate(() => ({ x: window.__aiTest.ghost().x, y: window.__aiTest.ghost().y }))).toEqual({ x: 150, y: 120 });
  const originalPage = await page.evaluate(() => window.__testEditor.getCurrentPageId());
  await page.evaluate(() => {
    window.__testEditor.createPage({ id: 'page:other', name: 'Other page' });
    window.__testEditor.setCurrentPage('page:other');
  });
  await expect(image).toHaveCount(0);
  await page.evaluate((id) => window.__testEditor.setCurrentPage(id), originalPage);
  await expect(image).toBeVisible();
});

test('right-clicks cannot relocate active help and images replace duplicate circular loading', async ({ page }) => {
  await page.evaluate(() => { window.__aiTest.ready(); window.__aiTest.capture(300, 240); });
  const prompt = page.getByTestId('ai-canvas-prompt');
  await prompt.locator('textarea').fill('Make a diagram');
  await prompt.locator('textarea').press('Enter');
  await expect(prompt.locator('textarea')).toHaveCount(0);
  const before = await prompt.boundingBox();
  await page.mouse.click(950, 500, { button: 'right' });
  await page.evaluate(() => window.__aiTest.capture(950, 500));
  expect(await prompt.boundingBox()).toEqual(before);
  await page.evaluate(() => window.__aiTest.image());
  await expect(page.getByTestId('ai-image-placeholder')).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('ai-busy-pill')).toHaveCount(0);
  await page.evaluate(() => window.__aiTest.finish());
  await expect(page.getByTestId('ai-image-placeholder')).toHaveCount(0);
  await expect(prompt).toHaveCount(0);
});
