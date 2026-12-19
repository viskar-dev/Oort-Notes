import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountImageSettings } = await import('/tests/browser/image-settings-fixture.tsx');
    mountImageSettings();
  });
  await page.getByRole('button', { name: 'Configure image generation' }).click();
});

test('shows a minimal labeled form and saves without size or encoding overrides', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Request URL')).toHaveValue('https://api.openai.com/v1/images/generations');
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('gpt-image-2.6-flare');
  await expect(dialog.getByLabel('Generation size')).toHaveCount(0);
  await expect(dialog.getByLabel('Output', { exact: true })).toHaveCount(0);
  await expect(dialog.locator('[data-slot="field-description"]')).toHaveCount(0);
  await expect(dialog.locator('p')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Image settings saved' })).toBeVisible();
  const [payload] = await page.evaluate(() => window.__imageSettingsTest.saves);
  expect(payload.config).not.toHaveProperty('size');
  expect(payload.config).not.toHaveProperty('output_format');
  expect(payload.config).not.toHaveProperty('api_key');
  expect(payload.apiKey).toBeNull();
});

test('invalid inputs use a toast and focus the field without adding visual descriptions', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  const url = dialog.getByLabel('Request URL');
  await url.fill('http://remote.example.com/generate');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(url).toHaveAttribute('aria-invalid', 'true');
  await expect(url).toBeFocused();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Enter an HTTPS request URL' })).toBeVisible();
  expect(await page.evaluate(() => window.__imageSettingsTest.saves.length)).toBe(0);
});

test('uses toast feedback for key removal and keeps Cancel non-destructive', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Remove saved API key' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'The saved key will be removed when you save.' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await page.evaluate(() => window.__imageSettingsTest.saves.length)).toBe(0);
  await page.getByRole('button', { name: 'Configure image generation' }).click();
  await expect(page.getByRole('switch', { name: 'Enable image generation' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Remove saved API key' })).toBeVisible();
});

test('save failures are toast-only and preserve the editable draft for retry', async ({ page }) => {
  await page.evaluate(() => { window.__imageSettingsTest.failSave = true; });
  const model = page.getByRole('dialog').getByLabel('Model', { exact: true });
  await model.fill('custom-image-model');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Could not save image settings' })).toBeVisible();
  await expect(model).toHaveValue('custom-image-model');
  await expect(page.getByRole('dialog').locator('p')).toHaveCount(0);
  await page.evaluate(() => { window.__imageSettingsTest.failSave = false; });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('stays usable on a narrow viewport with full-width input fields', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const dialog = page.getByRole('dialog');
  await expect.poll(async () => (await dialog.boundingBox())!.width).toBeLessThanOrEqual(329);
  await expect(dialog.getByLabel('Request URL')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  const widths = await dialog.locator('#image-endpoint, #image-model, #image-key').evaluateAll((inputs) => inputs.map((input) => Math.round(input.getBoundingClientRect().width)));
  expect(new Set(widths).size).toBe(1);
});

test('hovering the form does not create horizontal or nested vertical scrollbars', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  await dialog.hover();
  const metrics = await dialog.evaluate((root) => [root, ...root.querySelectorAll('*')].filter((node) => node instanceof HTMLElement)
    .filter((node) => ['auto', 'scroll'].includes(getComputedStyle(node).overflowY) || ['auto', 'scroll'].includes(getComputedStyle(node).overflowX))
    .map((node) => ({ tag: node.tagName, className: node.className, width: node.clientWidth, scrollWidth: node.scrollWidth, height: node.clientHeight, scrollHeight: node.scrollHeight })));
  expect(metrics.filter((node) => node.scrollWidth > node.width + 1)).toEqual([]);
  expect(metrics.filter((node) => node.scrollHeight > node.height + 1)).toHaveLength(0);
});

test('short viewports use one vertical scroll area and never a horizontal scrollbar', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  const scroll = page.getByTestId('image-settings-scroll');
  await scroll.hover();
  const metrics = await scroll.evaluate((node) => ({
    width: node.clientWidth, scrollWidth: node.scrollWidth, height: node.clientHeight, scrollHeight: node.scrollHeight,
    overflowX: getComputedStyle(node).overflowX,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.width + 1);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.height);
  expect(metrics.overflowX).toBe('hidden');
  await dialog.getByRole('switch', { name: 'Allow external MCP clients' }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('switch', { name: 'Allow external MCP clients' })).toBeInViewport();
});
