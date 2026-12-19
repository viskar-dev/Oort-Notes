import type { Editor, TLPageId, TLShape, TLShapePartial } from 'tldraw';
import { SHEET_GAP } from './sheet-layout';

export interface PageSize { width: number; height: number }
export const MIN_PAGE_DIMENSION = 200;
export const MAX_PAGE_DIMENSION = 20000;
const OWNER_META = 'oortSheetLayout';

export function sheetOwner(shape: TLShape, height: number, count: number): number {
  const stored = shape.meta[OWNER_META];
  if (stored && typeof stored === 'object' && !Array.isArray(stored) && typeof stored.sheet === 'number'
    && Number.isInteger(stored.sheet) && stored.sheet >= 0 && stored.sheet < count) return stored.sheet;
  return Math.min(count - 1, Math.max(0, Math.floor(shape.y / (height + SHEET_GAP))));
}

export function sheetOwnerMeta(sheet: number, height: number) {
  return { [OWNER_META]: { sheet, height } };
}

/** Undo/redo can replay a root record written before a sheet-height change.
 * Rebase that record using its explicit owner instead of moving it to the
 * sheet that happens to occupy the old global Y coordinate now. */
export function rebaseSheetRecord<T extends TLShape>(shape: T, height: number, count: number): T {
  const stored = shape.meta[OWNER_META];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored) || typeof stored.height !== 'number'
    || !Number.isFinite(stored.height) || stored.height <= 0 || stored.height === height) return shape;
  const sheet = sheetOwner(shape, stored.height, count);
  return { ...shape, y: shape.y + sheet * (height - stored.height), meta: { ...shape.meta, ...sheetOwnerMeta(sheet, height) } };
}

function validSize(value: unknown): value is PageSize {
  if (!value || typeof value !== 'object' || !('width' in value) || !('height' in value)) return false;
  return [value.width, value.height].every((number) => typeof number === 'number' && Number.isInteger(number)
    && number >= MIN_PAGE_DIMENSION && number <= MAX_PAGE_DIMENSION);
}

export function pageSizeBase(editor: Editor, pageId: TLPageId, fallback: PageSize): PageSize {
  const value = editor.getPage(pageId)?.meta.oortPageBaseSize;
  return validSize(value) ? { width: value.width, height: value.height } : { ...fallback };
}

export function scaledPageSize(base: PageSize, percent: number): PageSize {
  const result = { width: Math.round(base.width * percent / 100), height: Math.round(base.height * percent / 100) };
  if (!Number.isFinite(percent) || !validSize(result)) throw new Error('The requested page size is outside the supported bounds.');
  return result;
}

/** Plan every change before touching the document. Content remains the same
 * size and at the same sheet-local coordinates; only root shapes translate
 * with their sheet. Reject shrinking that would clip or relocate content. */
export function planPageResize(editor: Editor, pageId: TLPageId, previous: PageSize, next: PageSize, count: number, inset: number) {
  if (!validSize(next)) throw new Error('Page dimensions must be between 200 and 20000 canvas units.');
  const page = editor.getPage(pageId);
  if (!page || count < 1) throw new Error('The page layout is not ready yet.');
  const roots = editor.getSortedChildIdsForParent(pageId);
  const sheets = new Map<string, number>();
  const updates: TLShapePartial[] = [];
  for (const id of roots) {
    const shape = editor.getShape(id);
    const bounds = editor.getShapePageBounds(id);
    if (!shape || !bounds || ![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite)) {
      throw new Error('Some content is still loading. Wait before resizing the page.');
    }
    const sheet = sheetOwner(shape, previous.height, count);
    sheets.set(id, sheet);
    const top = sheet * (previous.height + SHEET_GAP);
    const localY = bounds.y - top;
    if (bounds.x < inset - 0.01 || localY < inset - 0.01 || bounds.x + bounds.w > next.width - inset + 0.01
      || localY + bounds.h > next.height - inset + 0.01) {
      throw new Error(`Page ${sheet + 1} contains content outside the requested size. Choose a larger size or move that content before shrinking.`);
    }
    updates.push({ id, type: shape.type, y: shape.y + sheet * (next.height - previous.height),
      meta: { ...shape.meta, ...sheetOwnerMeta(sheet, next.height) } });
  }
  const sheetOf = (shape: TLShape) => sheets.get((editor.getShapeAncestors(shape)[0] ?? shape).id);
  if (previous.height !== next.height) {
    for (const id of editor.getCurrentPageShapeIds()) {
      const shape = editor.getShape(id);
      if (!shape) continue;
      for (const binding of editor.getBindingsFromShape(id, 'arrow')) {
        const target = editor.getShape(binding.toId);
        if (target && sheetOf(shape) !== undefined && sheetOf(target) !== undefined && sheetOf(shape) !== sheetOf(target)) {
          throw new Error('A connector spans different sheets. Keep both ends on one sheet before resizing.');
        }
      }
    }
  }
  return { updates, meta: { ...page.meta, oortPageSize: { ...next }, oortPageBaseSize: { ...pageSizeBase(editor, pageId, previous) } } };
}
