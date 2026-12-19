import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => { await page.goto('/'); });

test('formats compact AI SVG in the actual edit view without changing the rendered source', async ({ page }) => {
  const original = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><g fill="red"><rect width="100" height="100"/><text x="10" y="30">Hello <tspan>world</tspan>!</text></g></svg>';
  await page.evaluate(async (svg) => {
    const { mountCanvas } = await import('/tests/browser/canvas-fixture.tsx');
    const editor = await mountCanvas();
    window.__testEditor = editor;
    editor.createShape({ id: 'shape:svg-test', type: 'svg-diagram', x: 100, y: 100,
      props: { w: 600, h: 400, svg, ratio: 2 / 3, draft: svg } });
    editor.setEditingShape('shape:svg-test');
  }, original);
  const area = page.locator('.svg-diagram-shape textarea');
  await expect(area).toBeVisible();
  const draft = await area.inputValue();
  expect(draft).toContain('\n  <g');
  expect(draft).toContain('\n    <rect');
  expect(draft).toContain('Hello <tspan>world</tspan>!');
  await area.press('Escape');
  await expect(area).toHaveCount(0);
  expect(await page.evaluate(() => window.__testEditor.getShape('shape:svg-test')?.props.svg)).toBe(original);
  await page.evaluate(() => window.__testEditor.setEditingShape('shape:svg-test'));
  await expect(area).toBeVisible();
  await area.press('Control+Enter');
  await expect(area).toHaveCount(0);
  const applied = await page.evaluate(() => window.__testEditor.getShape('shape:svg-test')?.props);
  expect(applied.draft).toContain('\n    <rect');
  expect(applied.svg).toContain('Hello <tspan>world</tspan>!');
});

test('keeps text, CSS, CDATA, xml:space and malformed drafts intact', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { formatSvgForEditing } = await import('/src/features/canvas/svg-diagram/format-svg.ts');
    const samples = [
      '<svg><text> A <tspan>B</tspan> C </text></svg>',
      '<svg><g xml:space="preserve"><path/> <path/></g></svg>',
      '<svg><style><![CDATA[text { white-space: pre; }]]></style></svg>',
      '<svg><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"> A <b>B</b> C </div></foreignObject></svg>',
    ];
    const formatted = samples.map(formatSvgForEditing);
    return { formatted, invalid: formatSvgForEditing('<svg><g>'), stable: formatted.every((svg) => formatSvgForEditing(svg) === svg) };
  });
  expect(results.formatted[0]).toContain('<text> A <tspan>B</tspan> C </text>');
  expect(results.formatted[1]).toContain('<g xml:space="preserve"><path/> <path/></g>');
  expect(results.formatted[2]).toContain('<![CDATA[text { white-space: pre; }]]>');
  expect(results.formatted[3]).toContain(' A <b>B</b> C ');
  expect(results.invalid).toBe('<svg><g>');
  expect(results.stable).toBe(true);
});
