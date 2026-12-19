import { expect, test } from '@playwright/test';

test('finite sizes show proportional icons in the menu and selected value', async ({ page }) => {
  await page.route('**/api/page-presets', (route) => route.fulfill({ json: [
    { id: 'a4-landscape', name: 'A4 Landscape', category: 'paper', size_label: '297 x 210 mm' },
    { id: 'ratio-16x9-landscape', name: '16:9 Landscape', category: 'ratio', size_label: '16:9' },
    { id: 'ratio-16x9-portrait', name: '16:9 Portrait', category: 'ratio', size_label: '9:16' },
    { id: 'ratio-1x1-square', name: '1:1 Square', category: 'ratio', size_label: '1:1' },
  ] }));
  await page.goto('/');
  await page.evaluate(async () => {
    const fixture = await import('/tests/browser/topic-create-fixture.tsx');
    fixture.mountTopicCreateDialog();
  });
  await page.getByText('Finite', { exact: true }).click();
  const trigger = page.getByRole('combobox', { name: 'Page size' });
  await expect(trigger).toContainText('A4 Portrait');
  await expect(trigger.locator('svg rect')).toHaveCount(1);
  await trigger.click();
  await expect(page.getByRole('option')).toHaveCount(4);
  const wide = page.getByRole('option', { name: '16:9', exact: true });
  const tall = page.getByRole('option', { name: '9:16', exact: true });
  const wideDimensions = await wide.locator('rect').evaluate((rect: SVGRectElement) => [rect.width.baseVal.value, rect.height.baseVal.value]);
  const tallDimensions = await tall.locator('rect').evaluate((rect: SVGRectElement) => [rect.width.baseVal.value, rect.height.baseVal.value]);
  expect(wideDimensions[0]).toBeGreaterThan(wideDimensions[1]);
  expect(tallDimensions[0]).toBeLessThan(tallDimensions[1]);
  await tall.click();
  await expect(trigger).toContainText('9:16');
  const selectedDimensions = await trigger.locator('rect').evaluate((rect: SVGRectElement) => [rect.width.baseVal.value, rect.height.baseVal.value]);
  expect(selectedDimensions[0]).toBeLessThan(selectedDimensions[1]);
});
