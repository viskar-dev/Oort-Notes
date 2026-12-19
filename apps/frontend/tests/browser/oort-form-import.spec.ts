import { expect, test, type Page } from '@playwright/test';

type Kind = 'notebook' | 'chapter' | 'topic';

function archive(kind: Kind) {
  return JSON.stringify({ app: 'oort-notes', kind, format: 2, data: { [`${kind}s`]: [{ name: 'Imported physics', id: 'original-id' }] } });
}

async function mount(page: Page, kind: Kind) {
  await page.route('**/api/ui-presets', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/page-presets', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  await page.evaluate(async (kind) => {
    const fixture = await import('/tests/browser/oort-form-fixture.tsx');
    fixture.mountOortForm(kind);
  }, kind);
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function selectFile(page: Page, kind: Kind, contents = archive(kind)) {
  await page.getByLabel(`${kind} .oort file`, { exact: true }).setInputFiles({
    name: `${kind}.oort`, mimeType: 'application/json', buffer: Buffer.from(contents),
  });
}

for (const kind of ['notebook', 'chapter', 'topic'] as const) {
  test(`${kind}: file selection prefills an editable name and imports only on submit`, async ({ page }) => {
    const requests: Record<string, string>[] = [];
    const endpoint = kind === 'notebook' ? '**/api/notebooks/import' : '**/api/share/import';
    await page.route(endpoint, async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { id: 'fresh-id', kind, notebook_id: 'notebook-destination', chapter_id: 'chapter-destination' } });
    });
    await mount(page, kind);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('A previous draft');
    await selectFile(page, kind);
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Imported physics');
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    expect(requests).toHaveLength(0);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('  Renamed physics  ');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].name).toBe('Renamed physics');
    expect(requests[0].archive).toBe(archive(kind));
    if (kind !== 'notebook') {
      expect(requests[0].destination_id).toBe(kind === 'chapter' ? 'notebook-destination' : 'chapter-destination');
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test(`${kind}: rejects the wrong kind and can return to Create without losing the name`, async ({ page }) => {
    await mount(page, kind);
    const otherKind = kind === 'topic' ? 'notebook' : 'topic';
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Keep my draft');
    await selectFile(page, kind, archive(otherKind));
    await expect(page.getByRole('alert')).toContainText(`This file contains a ${otherKind}`);
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Keep my draft');
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Dismiss import error' }).click();
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    await selectFile(page, kind);
    await page.getByRole('button', { name: 'Remove import file' }).click();
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Imported physics');
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
  });

  test(`${kind}: normal Create remains available without selecting a file`, async ({ page }) => {
    const created: Record<string, string>[] = [];
    const path = kind === 'notebook' ? 'notebooks' : kind === 'chapter' ? 'chapters' : 'topics';
    await page.route(`**/api/${path}*`, async (route) => {
      if (route.request().method() !== 'POST') { await route.fulfill({ json: [] }); return; }
      created.push(route.request().postDataJSON());
      await route.fulfill({ json: { id: 'created-id', name: 'New physics' } });
    });
    await mount(page, kind);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('New physics');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect.poll(() => created.length).toBe(1);
    expect(created[0].name).toBe('New physics');
    expect(created[0].archive).toBeUndefined();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('import failures retain the file and edited name for retry', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/share/import', async (route) => {
    attempts++;
    await route.fulfill(attempts === 1 ? { status: 502, body: 'Import failed' } : { json: { kind: 'chapter', id: 'fresh-id', notebook_id: 'notebook-destination' } });
  });
  await mount(page, 'chapter');
  await selectFile(page, 'chapter');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Try this name');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('HTTP 502');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Try this name');
  await expect(page.getByText('chapter.oort', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(attempts).toBe(2);
});

test('native file-picker cancellation preserves the draft; picking a file uses the same inline import flow', async ({ page }) => {
  await mount(page, 'notebook');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('My draft');
  await page.evaluate(() => {
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      invoke: async () => null, transformCallback: () => 1, unregisterCallback: () => {},
    } });
  });
  await page.getByRole('button', { name: 'Import notebook from .oort' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('My draft');
  await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
  await page.evaluate((text) => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      invoke: async (command: string) => {
        if (command === 'plugin:event|listen') return 1;
        if (command === 'plugin:event|unlisten') return null;
        if (command === 'plugin:dialog|open') return 'C:\\imports\\notebook.oort';
        if (command === 'read_oort_import') return text;
        throw new Error('Unexpected native command');
      },
    } });
  }, archive('notebook'));
  await page.getByRole('button', { name: 'Import notebook from .oort' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Imported physics');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
});
