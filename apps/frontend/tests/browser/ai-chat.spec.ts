import { expect, test } from '@playwright/test';

test('AI Elements render real reasoning, one evolving tool card, parameters, results, and errors', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountAiFixture } = await import('/tests/browser/ai-fixture.tsx');
    await mountAiFixture();
    window.__aiTest.ready();
    window.__aiTest.chat({ open: true, busy: true, streamingReasoning: 'Inspecting the selected shapes.', events: [
      { kind: 'user', text: 'Create two shapes' },
      { kind: 'agent', role: 'tool', tool: 'create_shapes', call_id: 'call-1', state: 'input-available', input: { count: 2 }, text: '', ok: null, image_base64: null },
    ] });
  });
  const panel = page.getByTestId('ai-chat-panel');
  await expect(panel.getByRole('log')).toBeVisible();
  await expect(panel.getByTestId('ai-reasoning')).toHaveCount(1);
  await expect(panel.getByText('Inspecting the selected shapes.')).toBeVisible();
  await expect(panel.getByTestId('ai-tool')).toHaveCount(1);
  await expect(panel.getByTestId('ai-tool')).toContainText('Running');
  await panel.getByTestId('ai-tool').getByRole('button').first().click();
  await expect(panel.getByText('Parameters', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__aiTest.chat({ streamingReasoning: '', busy: false, events: [
      { kind: 'user', text: 'Create two shapes' },
      { kind: 'agent', role: 'reasoning', text: 'Inspecting the selected shapes.', tool: null, ok: null, image_base64: null },
      { kind: 'agent', role: 'tool', tool: 'create_shapes', call_id: 'call-1', state: 'input-available', input: { count: 2 }, text: '', ok: null, image_base64: null },
      { kind: 'agent', role: 'tool', tool: 'create_shapes', call_id: 'call-1', state: 'output-available', text: '{"created":2}', ok: true, image_base64: null },
      { kind: 'agent', role: 'tool', tool: 'delete_shapes', call_id: 'call-2', state: 'output-error', text: 'Deletion was declined', ok: false, image_base64: null },
      { kind: 'agent', role: 'assistant', text: '**Two shapes created.**', tool: null, ok: null, image_base64: null },
    ] });
  });
  await expect(panel.getByTestId('ai-tool')).toHaveCount(2);
  await expect(panel.getByTestId('ai-tool').first()).toContainText('Completed');
  await expect(panel.getByTestId('ai-tool').first()).toContainText('Result');
  await expect(panel.getByText('Deletion was declined')).toBeVisible();
  await expect(panel.getByText('Two shapes created.')).toBeVisible();
  await expect(panel.locator('svg[class*="spin"]')).toHaveCount(0);
});

test('AI Elements composer supports multiline input and stops a busy request without a second send', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountAiFixture } = await import('/tests/browser/ai-fixture.tsx');
    await mountAiFixture();
    window.__aiTest.chat({ open: true });
  });
  const panel = page.getByTestId('ai-chat-panel');
  const input = panel.getByRole('textbox', { name: 'Message AI assistant' });
  await input.fill('First line');
  await input.press('Shift+Enter');
  await input.pressSequentially('Second line');
  await expect(input).toHaveValue('First line\nSecond line');
  await input.press('Enter');
  await expect(panel.getByRole('button', { name: 'Stop AI request' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Stop AI request' }).click();
  await expect(panel.getByRole('button', { name: 'Stop AI request' })).toBeDisabled();
  await expect(panel.getByText('Stopping…')).toBeVisible();
  await page.evaluate(() => window.__aiTest.finish());
  await expect(panel.getByRole('button', { name: 'Send message' })).toBeVisible();
});

test('a rejected image request is shown as Error with provider detail, not Completed', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { mountAiFixture } = await import('/tests/browser/ai-fixture.tsx');
    await mountAiFixture();
    window.__aiTest.chat({ open: true, busy: false, events: [
      { kind: 'user', text: 'Generate an image' },
      { kind: 'agent', role: 'tool', tool: 'generate_images', call_id: 'image-1', ok: true, image_base64: null,
        text: JSON.stringify({ completed: 0, requested: 1, status: 'failed_or_cancelled',
          results: [{ status: 'failed', error: 'HTTP 400, parameter: size: Invalid image size' }] }) },
    ] });
  });
  const tool = page.getByTestId('ai-tool');
  await expect(tool).toContainText('Error');
  await expect(tool).not.toContainText('Completed');
  await expect(tool.getByText('HTTP 400, parameter: size: Invalid image size', { exact: true })).toBeVisible();
});
