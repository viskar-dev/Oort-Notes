import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page) {
  const backend = { width: 800, height: 1000, snapshot: {} as Record<string, unknown>, failResize: false, requests: 0 };
  const topic = () => ({ id: 'layout-topic', chapter_id: 'layout-chapter', name: 'Finite topic', canvas_type: 'page',
    page_width: backend.width, page_height: backend.height, position: 0, is_pinned: false, last_opened_at: null, created_at: 0, updated_at: 0 });
  await page.route('**/api/notebooks/layout-notebook', (route) => route.fulfill({ json: { id: 'layout-notebook', name: 'Notebook' } }));
  await page.route('**/api/chapters/layout-chapter', (route) => route.fulfill({ json: {
    id: 'layout-chapter', notebook_id: 'layout-notebook', name: 'Chapter', canvas_type: 'infinite', ui_preset_id: null,
  } }));
  await page.route('**/api/chapters/layout-chapter/topics', (route) => route.fulfill({ json: [topic()] }));
  await page.route('**/api/ui-presets', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/topics/layout-topic/pages', (route) => route.fulfill({ json: [0, 1, 2].map((index) => ({
    id: `sheet-${index}`, topic_id: 'layout-topic', name: String(index + 1), position: index,
  })) }));
  await page.route('**/api/chapters/layout-chapter/canvas', async (route) => {
    if (route.request().method() === 'POST') {
      backend.snapshot = route.request().postDataJSON().snapshot;
      await route.fulfill({ json: {} });
    } else await route.fulfill({ json: { chapter_id: 'layout-chapter', snapshot: backend.snapshot } });
  });
  await page.route('**/api/topics/layout-topic/page-size', async (route) => {
    backend.requests++;
    if (backend.failResize) { await route.fulfill({ status: 500, body: 'Save failed' }); return; }
    const input = route.request().postDataJSON();
    expect(input.expected_width).toBe(backend.width);
    expect(input.expected_height).toBe(backend.height);
    backend.width = input.width;
    backend.height = input.height;
    backend.snapshot = input.snapshot;
    await route.fulfill({ json: topic() });
  });
  await mount(page);
  return backend;
}

async function mount(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    const fixture = await import('/tests/browser/page-canvas-fixture.tsx');
    fixture.mountPageCanvas();
  });
  await expect(page.locator('.tl-canvas').last()).toBeVisible();
  await expect(page.getByTestId('page-sheet')).toHaveCount(3);
}

async function applyScale(page: Page, value: string) {
  await page.locator('[data-settings-toggle]').click();
  await expect(page.getByRole('slider', { name: 'Page size', exact: true })).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Page size percentage' }).fill(value);
  await page.getByRole('button', { name: 'Apply size', exact: true }).click();
}

test('the full finite canvas renders and changing actual size keeps every object on its original sheet', async ({ page }) => {
  const backend = await setup(page);
  const before = await page.evaluate(() => {
    const editor = window.__editor!;
    editor.createShapes([
      { id: 'shape:on-first', type: 'geo', x: 100, y: 100, props: { w: 100, h: 100 } },
      { id: 'shape:on-second', type: 'geo', x: 100, y: 1120, props: { w: 100, h: 100 } },
      { id: 'shape:on-third', type: 'geo', x: 100, y: 2140, props: { w: 100, h: 100 } },
    ]);
    return editor.getZoomLevel();
  });
  await applyScale(page, '200');
  await expect.poll(() => backend.width).toBe(1600);
  await expect.poll(() => page.evaluate(() => window.__editor!.getIsReadonly())).toBe(false);
  const after = await page.evaluate(() => {
    const editor = window.__editor!;
    return { zoom: editor.getZoomLevel(), objects: ['shape:on-first', 'shape:on-second', 'shape:on-third'].map((id) => {
      const shape = editor.getShape(id)!;
      return { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h };
    }) };
  });
  expect(after.zoom).toBe(before);
  expect(after.objects).toEqual([{ x: 100, y: 100, w: 100, h: 100 }, { x: 100, y: 2120, w: 100, h: 100 }, { x: 100, y: 4140, w: 100, h: 100 }]);
  await mount(page);
  expect(await page.evaluate(() => window.__editor!.getShape('shape:on-second')!.y)).toBe(2120);
  await page.locator('[data-settings-toggle]').click();
  await expect(page.getByRole('spinbutton', { name: 'Page size percentage' })).toHaveValue('200');
});

test('shrinking refuses to move content onto another sheet', async ({ page }) => {
  const backend = await setup(page);
  await page.evaluate(() => window.__editor!.createShape({ id: 'shape:wide', type: 'geo', x: 100, y: 1120, props: { w: 600, h: 100 } }));
  await applyScale(page, '50');
  await expect(page.locator('[data-sonner-toast]:visible').filter({ hasText: 'Page size was not changed' })).toBeVisible();
  expect(backend.requests).toBe(0);
  expect(await page.evaluate(() => window.__editor!.getShape('shape:wide')!.y)).toBe(1120);
});

test('failed persistence restores original page contents and editability', async ({ page }) => {
  const backend = await setup(page);
  backend.failResize = true;
  await page.evaluate(() => window.__editor!.createShape({ id: 'shape:unchanged', type: 'geo', x: 100, y: 1120, props: { w: 100, h: 100 } }));
  await applyScale(page, '200');
  await expect(page.locator('[data-sonner-toast]:visible').filter({ hasText: 'Page size was not changed' })).toBeVisible();
  expect(await page.evaluate(() => window.__editor!.getShape('shape:unchanged')!.y)).toBe(1120);
  expect(await page.evaluate(() => window.__editor!.getIsReadonly())).toBe(false);
  expect(backend.width).toBe(800);
});

test('undo and redo after resizing cannot send restored content to another sheet', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const editor = window.__editor!;
    editor.markHistoryStoppingPoint();
    editor.createShape({ id: 'shape:undo-owner', type: 'geo', x: 100, y: 1120, props: { w: 100, h: 100 } });
    editor.markHistoryStoppingPoint();
  });
  await applyScale(page, '200');
  await expect.poll(() => page.evaluate(() => window.__editor!.getShape('shape:undo-owner')!.y)).toBe(2120);
  const result = await page.evaluate(() => {
    const editor = window.__editor!;
    editor.undo();
    const removed = !editor.getShape('shape:undo-owner');
    editor.redo();
    return { removed, y: editor.getShape('shape:undo-owner')?.y };
  });
  expect(result).toEqual({ removed: true, y: 2120 });
});

test('grouped children and bound arrows preserve their sizes, local coordinates, and connections', async ({ page }) => {
  await setup(page);
  const before = await page.evaluate(() => {
    const editor = window.__editor!;
    editor.createShapes([
      { id: 'shape:left-node', type: 'geo', x: 100, y: 1120, props: { w: 100, h: 100 } },
      { id: 'shape:right-node', type: 'geo', x: 400, y: 1120, props: { w: 100, h: 100 } },
      { id: 'shape:bound-arrow', type: 'arrow', x: 200, y: 1170, props: { start: { x: 0, y: 0 }, end: { x: 200, y: 0 } } },
      { id: 'shape:grouped-a', type: 'geo', x: 100, y: 2140, props: { w: 80, h: 80 } },
      { id: 'shape:grouped-b', type: 'geo', x: 220, y: 2140, props: { w: 80, h: 80 } },
    ]);
    editor.createBindings([
      { id: 'binding:arrow-start', type: 'arrow', fromId: 'shape:bound-arrow', toId: 'shape:left-node', props: { terminal: 'start', normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: true } },
      { id: 'binding:arrow-end', type: 'arrow', fromId: 'shape:bound-arrow', toId: 'shape:right-node', props: { terminal: 'end', normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: true } },
    ]);
    editor.groupShapes(['shape:grouped-a', 'shape:grouped-b']);
    const child = editor.getShape('shape:grouped-a')!;
    const arrow = editor.getShapePageBounds('shape:bound-arrow')!;
    return { child: { x: child.x, y: child.y, parentId: child.parentId }, arrow: { w: arrow.w, h: arrow.h, y: arrow.y }, childWorldY: editor.getShapePageBounds(child.id)!.y };
  });
  await applyScale(page, '200');
  await expect.poll(() => page.evaluate(() => window.__editor!.getIsReadonly())).toBe(false);
  const after = await page.evaluate(() => {
    const editor = window.__editor!;
    const child = editor.getShape('shape:grouped-a')!;
    const arrow = editor.getShapePageBounds('shape:bound-arrow')!;
    return { child: { x: child.x, y: child.y, parentId: child.parentId }, arrow: { w: arrow.w, h: arrow.h, y: arrow.y }, childWorldY: editor.getShapePageBounds(child.id)!.y, bindings: editor.getBindingsFromShape('shape:bound-arrow', 'arrow').length };
  });
  expect(after.child).toEqual(before.child);
  expect(after.childWorldY).toBeCloseTo(before.childWorldY + 2000);
  expect(after.arrow.w).toBeCloseTo(before.arrow.w);
  expect(after.arrow.h).toBeCloseTo(before.arrow.h);
  expect(after.arrow.y).toBeCloseTo(before.arrow.y + 1000);
  expect(after.bindings).toBe(2);
});
