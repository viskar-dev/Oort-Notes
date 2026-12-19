import type { Editor, TLPageId, TLShapePartial } from 'tldraw';

/** World-space gap between stacked sheets of a multi-page topic. */
export const SHEET_GAP = 20;
const LEGACY_SHEET_GAP = 40;
const GAP_META = 'oortSheetGap';

/** Preserve each sheet's local content positions when opening a stack saved
 * with the old spacing. Root shapes move once; grouped children move with
 * their parent. The per-page marker makes reopening/importing idempotent. */
export function reflowSheetGap(editor: Editor, pageId: TLPageId, pageHeight: number, sheetCount: number): boolean {
  const page = editor.getPage(pageId);
  if (!page || !(pageHeight > 0) || sheetCount < 1) return false;
  const stored = page.meta[GAP_META];
  const previousGap = typeof stored === 'number' && Number.isFinite(stored) && stored >= 0 && stored <= 1024
    ? stored : LEGACY_SHEET_GAP;
  if (previousGap === SHEET_GAP) return false;

  const updates: TLShapePartial[] = [];
  for (const id of editor.getSortedChildIdsForParent(pageId)) {
    const shape = editor.getShape(id);
    if (!shape) continue;
    const bounds = editor.getShapePageBounds(id);
    if (!bounds) continue;
    const anchorY = bounds.y + Math.min(bounds.h, pageHeight) / 2;
    const sheet = Math.min(sheetCount - 1, Math.max(0, Math.floor(anchorY / (pageHeight + previousGap))));
    if (sheet > 0) updates.push({ id, type: shape.type, y: shape.y + sheet * (SHEET_GAP - previousGap) });
  }
  editor.run(() => {
    editor.updateShapes(updates);
    editor.updatePage({ id: pageId, meta: { ...page.meta, [GAP_META]: SHEET_GAP } });
  }, { history: 'ignore', ignoreShapeLock: true });
  return true;
}
