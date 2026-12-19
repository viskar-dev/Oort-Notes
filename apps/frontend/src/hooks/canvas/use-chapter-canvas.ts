import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DefaultFontStyle,
  getSnapshot,
  loadSnapshot,
  type Editor,
  type TLCamera,
  type TLPageId,
  type TLShape,
  type TLUnknownShape,
} from 'tldraw';
import { api, type Topic, type TopicPage } from '@/lib/ipc';
import { defaultConfig } from '@/lib/preset-config';
import { useUiPresetStore } from '@/stores/ui-preset-store';
import { reflowSheetGap, SHEET_GAP } from '@/features/canvas/sheet-layout';
import { pageSizeBase, planPageResize, rebaseSheetRecord, sheetOwner, sheetOwnerMeta, type PageSize } from '@/features/canvas/page-size';
export { SHEET_GAP } from '@/features/canvas/sheet-layout';

// A topic owns a native tldraw page within its chapter snapshot.
const PAGE_PREFIX = 'page:';
const AUTOSAVE_DEBOUNCE_MS = 800;
const PAGE_PADDING = 10;
const SHEET_INSET = 24;
export type FitMode = 'screen' | 'page';

function topicIdToPageId(topicId: string): TLPageId {
  return (PAGE_PREFIX + topicId) as TLPageId;
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Put the canvas back on the preset's default font after a snapshot load.
 *  Snapshot loading replaces instance state, including the stylesForNextShape
 *  cache, so a toolbar effect that ran earlier would otherwise be wiped and
 *  new text would silently fall back to tldraw's stock 'draw' face. */
function applyDefaultFont(editor: Editor) {
  const config = useUiPresetStore.getState().config ?? defaultConfig();
  editor.setStyleForNextShapes(DefaultFontStyle, config.fonts.default);
}

/**
 * A topic deep link: the entry topic (and camera) from the URL's search
 * params, read once on mount. The URL is never written back afterwards.
 */
export interface CanvasDeeplink {
  initialViewport?: string | null;
}

/**
 * Smooth wheel panning for the finite topics. tldraw applies every wheel
 * delta instantly (`immediate: true`), so a mouse wheel's ~100px ticks land
 * as visible jumps. Here the wheel is intercepted (capture phase, on the
 * container's parent so we run before tldraw's own listener) and the deltas
 * accumulate into a camera target that a rAF loop eases toward — the
 * existing camera-constraint side effect keeps every applied frame inside
 * the stack. ctrl+wheel / trackpad pinch passes through untouched (native
 * zoom).
 */
function setupSmoothWheelPanning(editor: Editor): { cleanup: () => void; cancel: () => void } {
  // capture on an ancestor: at the container element itself, listener order
  // is registration order and tldraw's would already have run
  const host = editor.getContainer().parentElement ?? editor.getContainer();
  let target: { x: number; y: number } | null = null;
  let raf = 0;

  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    target = null;
  };

  const step = () => {
    if (!target) return;
    const cam = editor.getCamera();
    const nx = cam.x + (target.x - cam.x) * 0.3;
    const ny = cam.y + (target.y - cam.y) * 0.3;
    editor.setCamera({ x: nx, y: ny, z: cam.z }, { immediate: true });
    const applied = editor.getCamera();
    // the camera constraints refused part of the move (stack edge): align
    // the target with reality so the loop terminates
    if (Math.abs(applied.x - nx) > 0.01 || Math.abs(applied.y - ny) > 0.01) {
      target.x = applied.x;
      target.y = applied.y;
    }
    if (Math.abs(target.x - applied.x) < 0.5 && Math.abs(target.y - applied.y) < 0.5) {
      stop();
      return;
    }
    raf = requestAnimationFrame(step);
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // pinch / ctrl+wheel → tldraw's native zoom
    e.preventDefault();
    e.stopPropagation();
    const cam = editor.getCamera();
    if (!target) target = { x: cam.x, y: cam.y };
    const z = cam.z || 1;
    // mirror tldraw's normalizeWheel: deltas are negated, and shift+wheel is
    // horizontal on non-mac
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.shiftKey && !/Mac|iPod|iPhone|iPad/.test(window.navigator.platform)) {
      dx = dy;
      dy = 0;
    }
    target.x -= dx / z;
    target.y -= dy / z;
    if (!raf) raf = requestAnimationFrame(step);
  };

  host.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return {
    cleanup: () => {
      host.removeEventListener('wheel', onWheel, { capture: true } as EventListenerOptions);
      stop();
    },
    // drop the eased target without tearing the listener down — called by
    // programmatic camera fits (pager / fit toggle / refit) so their flush
    // position isn't dragged back by a still-running easing loop
    cancel: stop,
  };
}

function restoreViewport(editor: Editor, viewport?: string | null) {
  const values = viewport?.split(',').map(Number);
  if (!values || values.length !== 3 || !values.every(Number.isFinite) || values[2] <= 0) return false;
  const [x, y, z] = values;
  editor.setCamera({ x, y, z }, { immediate: true });
  return true;
}

// Wait for the previous editor’s last write before opening another topic
// in the same chapter. Its snapshot contains all topic pages.
const pendingSaves = new Map<string, Promise<void>>();
const unsavedSnapshots = new Map<string, Record<string, unknown>>();

export function useChapterCanvas(
  topic: Topic,
  topics: Topic[],
  pagePaddingRef?: { current: number },
  deeplink?: CanvasDeeplink,
  insetRef?: { current: number },
) {
  const isFiniteTopic = topic.canvas_type === 'page';
  const chapterId = topic.chapter_id;

  // keep the latest deeplink handlers reachable from mount-time callbacks
  const deeplinkRef = useRef<CanvasDeeplink | undefined>(undefined);
  deeplinkRef.current = deeplink;

  const editorRef = useRef<Editor | null>(null);
  const topicsRef = useRef(topics);
  topicsRef.current = topics;
  const editorReady = useRef(false);
  const layoutBusyRef = useRef(false);
  const [resizingPage, setResizingPage] = useState(false);
  const initialSize = { width: topic.page_width ?? 800, height: topic.page_height ?? 1100 };
  const sizeRef = useRef<PageSize>(initialSize);
  const [pageSize, setPageSize] = useState<PageSize>(initialSize);
  const [basePageSize, setBasePageSize] = useState<PageSize>(initialSize);
  const getPageSize = useCallback(() => sizeRef.current, []);
  const dirty = useRef(false);
  const unlistenRef = useRef<(() => void) | null>(null);
  const sweepCleanupRef = useRef<(() => void) | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const unregisterSideEffectsRef = useRef<(() => void)[]>([]);

  // the sheet clamp, shared with the text-measure sweep in handleMount
  // (text shapes compute their geometry live, so their measured size never
  // passes through the store's before/after-change side effects)
  const clampIntoSheetsRef = useRef<(x: number, y: number, w: number, h: number) => { x: number; y: number }>(
    (x, y) => ({ x, y }),
  );

  // smooth wheel panning teardown + "drop the pending wheel anim" hook
  const smoothWheelCleanupRef = useRef<(() => void) | null>(null);
  // programmatic camera fits (pager, fit toggle, refit) cancel any in-flight
  // wheel easing first — otherwise it keeps steering the camera toward the
  // stale scroll target and the fitted sheet ends up floating mid-viewport
  const smoothWheelCancelRef = useRef<(() => void) | null>(null);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // camera → pager sync teardown (finite topics): free wheel-scrolling must
  // keep the pager's active page following what's actually in view
  const cameraSyncTeardownRef = useRef<(() => void) | null>(null);
  // addSheet()/aiAddPage() extend the stack after mount, while the containment
  // side effects are registered by `registerStackSideEffects` further down.
  // They reach it through this ref so a new sheet can refresh the handlers.
  // The handlers themselves read the sheet count from `activePagesRef` at
  // call time, so a stale registration can never clamp a shape into the
  // previous sheet (the "typing lands on the page above" bug).
  const registerStackSideEffectsRef = useRef<((editor: Editor) => void) | null>(
    null,
  );

  // page-mode state: the open topic's sheets (order = vertical position)
  const activePagesRef = useRef<TopicPage[]>([]);
  const [activePages, setActivePages] = useState<TopicPage[]>([]);
  const [activePageIndex, setActivePageIndex] = useState(0);

  const [fitMode, setFitMode] = useState<FitMode>('screen');
  const fitModeRef = useRef<FitMode>('screen');
  const [error, setError] = useState<string | null>(null);

  // viewport padding around the sheets (user-configurable in settings)
  const getPadding = useCallback(
    () => pagePaddingRef?.current ?? PAGE_PADDING,
    [pagePaddingRef],
  );

  // the sheet's inner boundary: how close content may come to the page edge
  // (user-configurable in settings)
  const getInset = useCallback(
    () => Math.max(insetRef?.current ?? SHEET_INSET, 0),
    [insetRef],
  );

  const saveCanvas = useCallback((editor: Editor) => {
    if (!dirty.current || !editorReady.current || layoutBusyRef.current) return;
    const snapshot = getSnapshot(editor.store) as unknown as Record<string, unknown>;
    dirty.current = false;
    unsavedSnapshots.set(chapterId, snapshot);
    const previous = pendingSaves.get(chapterId);
    const write = (previous ?? Promise.resolve())
      .then(() => api.saveChapterCanvas(chapterId, snapshot, null))
      .then(() => {
        if (unsavedSnapshots.get(chapterId) === snapshot) unsavedSnapshots.delete(chapterId);
      })
      .catch((error) => {
        dirty.current = true;
        console.error('canvas save failed', error);
      })
      .finally(() => {
        if (pendingSaves.get(chapterId) === write) pendingSaves.delete(chapterId);
      });
    pendingSaves.set(chapterId, write);
  }, [chapterId]);

  const scheduleSave = useCallback((editor: Editor) => {
    dirty.current = true;
    clearTimeout(saveTimerRef.current);
    if (layoutBusyRef.current) return;
    saveTimerRef.current = setTimeout(() => saveCanvas(editor), AUTOSAVE_DEBOUNCE_MS);
  }, [saveCanvas]);

  const stackHeight = useCallback(
    (count: number) => (count > 0 ? count * (getPageSize().height + SHEET_GAP) - SHEET_GAP : getPageSize().height),
    [getPageSize],
  );

  /// Region y offset of sheet index i inside the topic's stack (world units).
  const sheetY = useCallback(
    (index: number) => index * (getPageSize().height + SHEET_GAP),
    [getPageSize],
  );

  /// Page-mode camera constraints: the camera can never leave the stack.
  const applyStackConstraints = useCallback(
    (editor: Editor, sheetCount: number) => {
      const size = getPageSize();
        editor.setCameraOptions({
          constraints: {
            bounds: { x: 0, y: 0, w: size.width, h: stackHeight(sheetCount) },
            padding: { x: getPadding(), y: getPadding() },
            origin: { x: 0, y: 0 },
            initialZoom: 'fit-x-100',
            // Zoom limits must not shrink as sheets are added to the stack.
            baseZoom: 'default',
            // x stays inside the page column. y uses 'outside' so the camera
            // can scroll the last sheet's *top* to the viewport top; with
            // 'contain' the stack bottom is welded to the viewport bottom, so
            // adding a page left the previous sheet + gap visible above it.
            behavior: { x: 'contain', y: 'outside' },
          },
        });
    },
    [getPageSize, stackHeight, getPadding],
  );

  /// Fit the sheet to the available viewport. 'screen': width matches the
  /// viewport with padding — the stack stays reachable by scrolling.
  /// 'page': the whole current sheet fits, vertically centered.
  const applyFit = useCallback(
    (editor: Editor, mode: FitMode, index = 0) => {
      const { width: pw, height: ph } = getPageSize();
      // a fitted camera must stick: kill any in-flight wheel easing, or its
      // eased target keeps steering and the sheet floats mid-viewport
      smoothWheelCancelRef.current?.();
      clearTimeout(fitTimerRef.current);
      const screen = editor.getViewportScreenBounds();
      const p = getPadding();
      const target =
        mode === 'screen'
          ? (() => {
              const z = (screen.w - p * 2) / pw;
              // width fits; the sheet centers horizontally in the available
              // area (sidebar open/closed) and scrolls vertically
              return { x: screen.w / (2 * z) - pw / 2, y: p / z - sheetY(index), z };
            })()
          : (() => {
              const z = Math.min((screen.w - p * 2) / pw, (screen.h - p * 2) / ph);
              return { x: screen.w / (2 * z) - pw / 2, y: p / z + (screen.h / z - ph) / 2 - sheetY(index), z };
            })();
      // the constraint system normalizes the camera once right after its
      // options change (to initialZoom); a second application sticks
      editor.setCamera(target, { immediate: true });
      fitTimerRef.current = setTimeout(() => {
        fitTimerRef.current = undefined;
        if (editorRef.current === editor) editor.setCamera(target, { immediate: true });
      }, 80);
    },
    [getPageSize, sheetY, getPadding],
  );

  const applyFitMode = useCallback(
    (mode: FitMode) => {
      const editor = editorRef.current;
      if (!editor || !isFiniteTopic) return;
      fitModeRef.current = mode;
      setFitMode(mode);
      applyFit(editor, mode, activePageIndexRef.current);
    },
    [applyFit, isFiniteTopic],
  );

  const toggleFitMode = useCallback(() => {
    applyFitMode(fitModeRef.current === 'screen' ? 'page' : 'screen');
  }, [applyFitMode]);

  /// Re-apply constraints + current fit: called when the viewport geometry
  /// changes (sidebar toggled, window resized, page padding changed) so the
  /// sheet always centers itself in whatever area it has.
  const refit = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !isFiniteTopic) return;
    editor.run(() => {
      applyStackConstraints(editor, activePagesRef.current.length);
      applyFit(editor, fitModeRef.current, activePageIndexRef.current);
    }, { history: 'ignore' });
  }, [applyStackConstraints, applyFit, isFiniteTopic]);

  const activePageIndexRef = useRef(0);

  const goToSheet = useCallback(
    (index: number) => {
      const editor = editorRef.current;
      if (!editor || !isFiniteTopic) return;
      const count = activePagesRef.current.length;
      const clamped = Math.min(Math.max(index, 0), Math.max(count - 1, 0));
      applyFit(editor, fitModeRef.current, clamped);
      activePageIndexRef.current = clamped;
      setActivePageIndex(clamped);
    },
    [applyFit, isFiniteTopic],
  );

  // Serialize UI and AI appends so each new sheet gets the next index.
  const sheetQueue = useRef<Promise<unknown>>(Promise.resolve());
  const aiAddPage = useCallback((topicId: string) => {
    const add = async () => {
      if (layoutBusyRef.current) throw new Error('Wait for the page size to finish updating.');
      const target = topicsRef.current.find((entry) => entry.id === topicId);
      if (target?.canvas_type !== 'page') throw new Error('Choose a finite topic in this chapter.');
      const active = topicId === topic.id;
      const rows = active ? activePagesRef.current : await api.listTopicPages(topicId);
      const created = await api.createTopicPage(topicId, String(rows.length + 1));
      const editor = editorRef.current;
      if (active && editor) {
        activePagesRef.current = [...rows, created];
        setActivePages(activePagesRef.current);
        registerStackSideEffectsRef.current?.(editor);
        editor.run(() => {
          applyStackConstraints(editor, rows.length + 1);
          goToSheet(rows.length);
        }, { history: 'ignore' });
      }
      return { id: created.id, name: created.name, index: rows.length };
    };
    const result = sheetQueue.current.then(add);
    sheetQueue.current = result.catch(() => undefined);
    return result;
  }, [topic.id, applyStackConstraints, goToSheet]);

  const addSheet = useCallback(() => {
    if (!editorReady.current || !isFiniteTopic) return;
    void aiAddPage(topic.id).catch((error) => setError(toErrorMessage(error)));
  }, [aiAddPage, isFiniteTopic, topic.id]);

  const aiPages = useCallback(() => ({
    active_topic_id: topic.id,
    topics: topicsRef.current.filter((entry) => entry.canvas_type === 'page').map((entry) => ({
      id: entry.id,
      name: entry.name,
      page_count: entry.id === topic.id ? activePagesRef.current.length : undefined,
    })),
    addPage: aiAddPage,
  }), [aiAddPage, topic.id]);

  /// Page-mode sheet containment: shapes live inside the sheet regions of
  /// the stack — never in the gap between two sheets. The sheet count and
  /// stack height are read from `activePagesRef` at call time (not captured
  /// when the handlers are registered): adding a sheet updates the ref, and
  /// a clamp registered for the previous count would otherwise pull fresh
  /// content into the sheet above.
  const registerStackSideEffects = useCallback(
    (editor: Editor) => {
      unregisterSideEffectsRef.current.forEach((fn) => fn());
      const { width: pw, height: ph } = getPageSize();
      const maxW = () => pw - getInset() * 2;

      // current stack geometry, read live for the same reason as above
      const stackHNow = () => {
        const count = activePagesRef.current.length;
        return count > 0 ? count * (ph + SHEET_GAP) - SHEET_GAP : ph;
      };
      const sheetCountNow = () => Math.max(1, activePagesRef.current.length);

      /// Clamps a shape into the sheet region it overlaps most: x within the
      /// sheet's width, y within that sheet's band. Shapes land on a page —
      /// never in the dead space between two pages. Shapes taller than one
      /// sheet fall back to stack-wide clamping (they must span sheets).
      const clampIntoSheets = (x: number, y: number, w: number, h: number) => {
        const stackH = stackHNow();
        const sheetCount = sheetCountNow();
        const inset = getInset();
        const cx = w >= maxW() ? inset : Math.min(Math.max(x, inset), pw - inset - w);
        if (h >= ph - inset * 2) {
          // taller than a sheet: span the stack rather than overflow one page
          const cy = Math.min(Math.max(y, inset), stackH - inset - h);
          return { x: cx, y: cy };
        }
        // the sheet the shape overlaps most — never the dead space between
        let best = 0;
        let bestOverlap = -Infinity;
        for (let i = 0; i < sheetCount; i++) {
          const top = i * (ph + SHEET_GAP);
          const overlap = Math.min(y + h, top + ph) - Math.max(y, top);
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            best = i;
          }
        }
        const top = best * (ph + SHEET_GAP);
        const cy = Math.min(Math.max(y, top + inset), top + ph - inset - h);
        return { x: cx, y: cy };
      };
      // shared with the text-measure sweep (see handleMount)
      clampIntoSheetsRef.current = clampIntoSheets;

      const boundsOf = (shape: TLUnknownShape) => {
        try {
          // getShapeGeometry: the editor's cached path (raw
          // shapeUtil.getGeometry recomputes on every call)
          return editor.getShapeGeometry(shape as unknown as TLShape).bounds;
        } catch {
          const props = shape.props as { w?: number; h?: number };
          return {
            x: shape.x,
            y: shape.y,
            w: Number(props?.w) || 1,
            h: Number(props?.h) || 1,
          };
        }
      };

      // the sheet never touches the viewport edges: clamp the camera so at
      // least `padding` px of canvas stays visible around the stack. When the
      // padded stack fits the axis, it is forced to center (tldraw's
      // 'contain' would otherwise pin it to the constraints origin);
      // zoomed in past that, horizontal panning is clamped to keep at least
      // `padding` px of the page column on screen.
      const clampX = (cam: number, viewport: number, stack: number, z: number) => {
        const p = getPadding();
        if (stack * z + p * 2 <= viewport) return viewport / (2 * z) - stack / 2;
        const fittedLo = p / z;
        const fittedHi = (viewport - p) / z - stack;
        if (fittedLo <= fittedHi) return Math.min(Math.max(cam, fittedLo), fittedHi);
        return Math.min(Math.max(cam, p / z - stack), (viewport - p) / z);
      };
      // Vertical range: from the first sheet top-aligned to the last sheet
      // top-aligned. 'contain' would weld the stack bottom to the viewport
      // bottom, so the last sheet could never reach the top (adding a page
      // left the previous sheet + gap above it). A tall last sheet may also
      // scroll further to its bottom; a short first sheet may center for
      // page fit.
      const clampY = (cam: number, viewport: number, z: number) => {
        const p = getPadding();
        const stack = stackHNow();
        if (stack * z + p * 2 <= viewport) return viewport / (2 * z) - stack / 2;
        const lastTop = (sheetCountNow() - 1) * (ph + SHEET_GAP);
        const hi = p / z + Math.max(0, (viewport / z - ph) / 2);
        const lo = Math.min(p / z - lastTop, (viewport - p) / z - stack);
        return Math.min(Math.max(cam, lo), hi);
      };
      const cameraMargin = (_prev: TLCamera, next: TLCamera) => {
        const { w: W, h: H } = editor.getViewportScreenBounds();
        const z = next.z || 1;
        const x = clampX(next.x, W, pw, z);
        const y = clampY(next.y, H, z);
        if (x === next.x && y === next.y) return next;
        return { ...next, x, y };
      };

      unregisterSideEffectsRef.current = [
        editor.sideEffects.registerBeforeChangeHandler('camera', cameraMargin),
        editor.sideEffects.registerBeforeCreateHandler('shape', (shape) => {
          if (shape.parentId !== editor.getCurrentPageId()) return shape;
          const rebased = rebaseSheetRecord(shape, ph, sheetCountNow());
          const bounds = boundsOf(rebased);
          const { x, y } = clampIntoSheets(rebased.x, rebased.y, bounds.w, bounds.h);
          const next = { ...rebased, x, y };
          return { ...next, meta: { ...next.meta, ...sheetOwnerMeta(sheetOwner({ ...next, meta: {} }, ph, sheetCountNow()), ph) } };
        }),
        editor.sideEffects.registerBeforeChangeHandler('shape', (_prev, next) => {
          if (next.parentId !== editor.getCurrentPageId()) return next;
          const rebased = rebaseSheetRecord(next, ph, sheetCountNow());
          const bounds = boundsOf(rebased);
          const { x, y } = clampIntoSheets(rebased.x, rebased.y, bounds.w, bounds.h);
          const placed = { ...rebased, x, y };
          const sheet = sheetOwner({ ...placed, meta: {} }, ph, sheetCountNow());
          const owner = placed.meta.oortSheetLayout;
          if (rebased === next && x === next.x && y === next.y && owner && typeof owner === 'object' && !Array.isArray(owner) && owner.sheet === sheet && owner.height === ph) return next;
          return { ...placed, meta: { ...placed.meta, ...sheetOwnerMeta(sheet, ph) } };
        }),
        // text shapes self-measure AFTER creation (the empty paragraph starts
        // with h=1 and grows once tiptap mounts) — that growth must not push
        // them off their sheet, so re-clamp here too
        editor.sideEffects.registerAfterChangeHandler('shape', (_prev, next) => {
          if (next.type !== 'text' || next.parentId !== editor.getCurrentPageId()) return;
          const bounds = boundsOf(next);
          const inset = getInset();
          const { x, y } = clampIntoSheets(next.x, next.y, bounds.w, bounds.h);
          if (x !== next.x || y !== next.y) {
            editor.updateShape({ id: next.id, type: 'text', x, y });
            return;
          }
          // overflowing text wraps at the sheet edge: fix its width and let
          // tldraw break the line
          const props = next.props as { autoSize?: boolean; w?: number };
          if (!props.autoSize) return;
          if (next.x + bounds.w > pw - inset) {
            editor.updateShape({
              id: next.id,
              type: 'text',
              props: { autoSize: false, w: Math.max(pw - inset - next.x, 40) },
            });
          }
        }),
      ];
    },
    [getPageSize, getPadding, getInset],
  );

  // exposed to addSheet()/aiAddPage() above, which extend the stack after
  // mount and must re-register the clamp for the new sheet count
  registerStackSideEffectsRef.current = registerStackSideEffects;

  const resizePages = useCallback(async (next: PageSize) => {
    const editor = editorRef.current;
    if (!editor || !editorReady.current || !isFiniteTopic) throw new Error('The finite canvas is not ready yet.');
    if (layoutBusyRef.current || editor.getIsReadonly()) throw new Error('Wait until the canvas is editable before resizing.');
    const previous = { ...getPageSize() };
    if (next.width === previous.width && next.height === previous.height) return;
    editor.complete();
    const pageId = topicIdToPageId(topic.id);
    const plan = planPageResize(editor, pageId, previous, next, activePagesRef.current.length, getInset());
    const before = getSnapshot(editor.store);
    const camera = { ...editor.getCamera() };
    const wasDirty = dirty.current;
    const previousWrite = pendingSaves.get(chapterId);
    layoutBusyRef.current = true;
    setResizingPage(true);
    clearTimeout(saveTimerRef.current);
    clearTimeout(fitTimerRef.current);
    smoothWheelCancelRef.current?.();
    editor.updateInstanceState({ isReadonly: true });
    unsavedSnapshots.set(chapterId, before as unknown as Record<string, unknown>);

    const operation = (async () => {
      await previousWrite;
      if (editorRef.current !== editor || editor.isDisposed) throw new Error('The canvas was closed before resizing.');
      unregisterSideEffectsRef.current.forEach((stop) => stop());
      unregisterSideEffectsRef.current = [];
      let snapshot = before;
      // Temporarily enable programmatic updates inside one synchronous batch;
      // users and incoming mutating tools stay blocked across the async save.
      editor.run(() => {
        editor.updateInstanceState({ isReadonly: false });
        editor.updateShapes(plan.updates);
        editor.updatePage({ id: pageId, meta: plan.meta });
        snapshot = getSnapshot(editor.store);
        editor.updateInstanceState({ isReadonly: true });
      }, { history: 'ignore', ignoreShapeLock: true });
      const updated = await api.resizeTopicPages(topic.id, {
        width: next.width, height: next.height, expected_width: previous.width, expected_height: previous.height,
        snapshot: snapshot as unknown as Record<string, unknown>,
      });
      unsavedSnapshots.delete(chapterId);
      return updated;
    })();
    const tracked = operation.then(() => undefined, () => undefined);
    pendingSaves.set(chapterId, tracked);
    let succeeded = false;
    try {
      const updated = await operation;
      succeeded = true;
      if (editorRef.current !== editor || editor.isDisposed) return;
      sizeRef.current = { width: updated.page_width!, height: updated.page_height! };
      setPageSize(sizeRef.current);
      setBasePageSize(pageSizeBase(editor, pageId, previous));
      registerStackSideEffects(editor);
      applyStackConstraints(editor, activePagesRef.current.length);
      // Keep the same view scale and the same sheet-local viewport position.
      editor.setCamera({ ...camera, y: camera.y - activePageIndexRef.current * (next.height - previous.height) }, { immediate: true });
    } catch (error) {
      if (editorRef.current === editor && !editor.isDisposed) {
        loadSnapshot(editor.store, before);
        registerStackSideEffects(editor);
        applyStackConstraints(editor, activePagesRef.current.length);
        editor.setCamera(camera, { immediate: true });
      }
      throw error;
    } finally {
      if (pendingSaves.get(chapterId) === tracked) pendingSaves.delete(chapterId);
      if (editorRef.current === editor && !editor.isDisposed) {
        editor.updateInstanceState({ isReadonly: false });
        layoutBusyRef.current = false;
        setResizingPage(false);
        dirty.current = succeeded ? false : wasDirty;
        if (succeeded || wasDirty) scheduleSave(editor);
      }
    }
  }, [chapterId, topic.id, isFiniteTopic, getPageSize, getInset, registerStackSideEffects, applyStackConstraints, scheduleSave]);

  const handleMount = useCallback(
    async (editor: Editor) => {
      editorRef.current = editor;
      // handy for debugging/e2e drives in dev
      if (import.meta.env.DEV) {
        (window as unknown as { __editor?: Editor }).__editor = editor;
      }
      editor.user.updateUserPreferences({ colorScheme: 'dark' });

      try {
        await pendingSaves.get(chapterId);
        const [canvas, sheets] = await Promise.all([
          api.loadChapterCanvas(chapterId),
          isFiniteTopic ? api.listTopicPages(topic.id) : Promise.resolve([]),
        ]);
        if (editorRef.current !== editor) return;

        const pendingSnapshot = unsavedSnapshots.get(chapterId);
        let sheetLayoutChanged = false;
        const snapshot = pendingSnapshot ?? canvas.snapshot;
        const hasSnapshot = snapshot && Object.keys(snapshot).length > 0;
        if (hasSnapshot) {
          loadSnapshot(editor.store, snapshot as unknown as Parameters<typeof loadSnapshot>[1]);
        }
        applyDefaultFont(editor);

          const pageId = topicIdToPageId(topic.id);
        editor.run(() => {
          const initialPage = editor.getCurrentPageId();
          const existing = editor.getPage(pageId);
          if (!existing) editor.createPage({ id: pageId, name: topic.name });
          else if (existing.name !== topic.name) editor.updatePage({ id: pageId, name: topic.name });
          editor.setCurrentPage(pageId);
          if (!hasSnapshot && initialPage !== pageId) editor.deletePage(initialPage);
        }, { history: 'ignore' });

        if (isFiniteTopic) {
          const rows = sheets.length ? sheets : [await api.createTopicPage(topic.id, '1', topic.id + '-first-sheet')];
          if (editorRef.current !== editor) return;
          activePagesRef.current = rows;
          setActivePages(rows);
          sheetLayoutChanged = reflowSheetGap(editor, pageId, getPageSize().height, rows.length);
          setBasePageSize(pageSizeBase(editor, pageId, getPageSize()));
          registerStackSideEffects(editor);
          editor.run(() => {
            applyStackConstraints(editor, rows.length);
            applyFit(editor, fitModeRef.current, 0);
          }, { history: 'ignore' });
        } else if (!restoreViewport(editor, deeplinkRef.current?.initialViewport)) {
          editor.zoomToFit({ immediate: true } as never);
        }
        editorReady.current = true;
        if (pendingSnapshot || sheetLayoutChanged) scheduleSave(editor);
      } catch (e) {
        if (editorRef.current === editor) setError(toErrorMessage(e));
        console.error('topic canvas load failed', e);
        return;
      }

      unlistenRef.current = editor.store.listen(() => scheduleSave(editor));

      // pages: PDF-like smooth wheel scrolling (eased camera, no jumps)
      if (isFiniteTopic) {
        smoothWheelCleanupRef.current?.();
        smoothWheelCancelRef.current?.();
        const wheel = setupSmoothWheelPanning(editor);
        smoothWheelCleanupRef.current = wheel.cleanup;
        smoothWheelCancelRef.current = wheel.cancel;

        // camera → pager sync: while the user free-scrolls the stack, the
        // sheet covering the viewport's center becomes the active page —
        // chip only, the camera itself is never touched
        let syncTimer: ReturnType<typeof setTimeout> | undefined;
        const syncFromCamera = () => {
          const count = activePagesRef.current.length;
          if (count === 0) return;
          const vp = editor.getViewportScreenBounds();
          const centerY = editor.screenToPage({ x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }).y;
          const stepY = getPageSize().height + SHEET_GAP;
          const idx = Math.min(Math.max(Math.round(centerY / stepY), 0), count - 1);
          if (idx !== activePageIndexRef.current) {
            activePageIndexRef.current = idx;
            setActivePageIndex(idx);
          }
        };
        const unsubscribe = editor.store.listen((changes) => {
          if (!Object.keys(changes.changes.updated ?? {}).some((k) => k.startsWith('camera:')))
            return;
          clearTimeout(syncTimer);
          syncTimer = setTimeout(syncFromCamera, 120);
        }, { scope: 'session' });
        cameraSyncTeardownRef.current = () => { clearTimeout(syncTimer); unsubscribe(); };
      }

      // text shapes compute their geometry live (measured from the rich
      // text), so their real size never passes through the store's
      // before/after-change side effects: after fonts load (or any edit),
      // sweep the page's text shapes back into their sheet. The shape being
      // edited is skipped — clamping mid-typing would jump the text.
      if (isFiniteTopic) {
        const sweep = () => {
          if (layoutBusyRef.current) return;
          if (editorRef.current !== editor) return;
          const editingId = editor.getEditingShapeId();
          for (const shape of editor.getCurrentPageShapes()) {
            if (shape.type !== 'text' || shape.id === editingId || shape.parentId !== editor.getCurrentPageId()) continue;
            let bounds: { w: number; h: number };
            try {
              bounds = editor.getShapeGeometry(shape).bounds;
            } catch {
              continue;
            }
            const { x, y } = clampIntoSheetsRef.current(shape.x, shape.y, bounds.w, bounds.h);
            if (x !== shape.x || y !== shape.y) {
              editor.updateShape({ id: shape.id, type: 'text', x, y });
            }
          }
        };
        let sweepTimer: ReturnType<typeof setTimeout> | undefined;
        const scheduleSweep = () => {
          clearTimeout(sweepTimer);
          sweepTimer = setTimeout(sweep, 250);
        };
        document.fonts?.ready.then(() => sweep()).catch(() => {});
        const unsubscribe = editor.store.listen(scheduleSweep);
        sweepCleanupRef.current = () => { clearTimeout(sweepTimer); unsubscribe(); };
      }
    },
    [chapterId, topic.id, topic.name, getPageSize, isFiniteTopic, scheduleSave, registerStackSideEffects, applyStackConstraints, applyFit],
  );
  // flush a pending debounced save when leaving the chapter
  useEffect(
    () => () => {
      clearTimeout(saveTimerRef.current);
      clearTimeout(fitTimerRef.current);
      unlistenRef.current?.();
      sweepCleanupRef.current?.();
      unregisterSideEffectsRef.current.forEach((fn) => fn());
      unregisterSideEffectsRef.current = [];
      smoothWheelCleanupRef.current?.();
      smoothWheelCancelRef.current?.();
      smoothWheelCleanupRef.current = null;
      smoothWheelCancelRef.current = null;
      cameraSyncTeardownRef.current?.();
      cameraSyncTeardownRef.current = null;
      const editor = editorRef.current;
      if (editor) saveCanvas(editor);
      editorRef.current = null;
      editorReady.current = false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // stable identity: consumers use it as an effect dependency; a new function
  // per render would re-run those effects (and in view mode that meant a
  // readonly/camera toggle loop)
  const getEditor = useCallback(() => editorReady.current ? editorRef.current : null, []);

  return {
    activePages,
    activePageIndex,
    fitMode,
    error,
    handleMount,
    toggleFitMode,
    applyFitMode,
    resizePages,
    resizingPage,
    pageSize,
    basePageSize,
    refit,
    goToSheet,
    addSheet,
    aiPages,
    getEditor,
  };
}
