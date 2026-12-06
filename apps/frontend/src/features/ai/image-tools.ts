import { AssetRecordType, createShapeId, MediaHelpers, type Editor } from 'tldraw';
import type { AiExecutorDeps } from './executors';
import { useAiGhostStore } from './ghost-store';

interface ImageSlot {
  x: number;
  y: number;
  width: number;
  height: number;
  ghost: string;
  done: boolean;
}
interface ImageJob {
  editor: Editor;
  pageId: string;
  slots: ImageSlot[];
  timer: ReturnType<typeof setTimeout>;
}
const jobs = new Map<string, ImageJob>();
const overlaps = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function assertSpace(deps: AiExecutorDeps, slot: ImageSlot) {
  const rect = { x: slot.x, y: slot.y, w: slot.width, h: slot.height };
  for (const job of jobs.values()) {
    if (job.editor !== deps.editor || job.pageId !== deps.editor.getCurrentPageId()) continue;
    for (const other of job.slots) {
      if (
        other !== slot &&
        !other.done &&
        overlaps(rect, { x: other.x, y: other.y, w: other.width, h: other.height })
      )
        throw new Error('image space is reserved by another generation');
    }
  }
  const context = deps.context();
  const page = context.canvas_type === 'page' ? context.page : null;
  if (page) {
    const sheet = Math.floor(slot.y / (page.height + page.gap));
    const top = sheet * (page.height + page.gap);
    if (
      sheet < 0 ||
      sheet >= page.count ||
      slot.x < 40 ||
      slot.x + slot.width > page.width - 40 ||
      slot.y < top + 40 ||
      slot.y + slot.height > top + page.height - 40
    )
      throw new Error(
        'image must fit inside an existing sheet with 40-unit margins; inspect get_canvas or add a page',
      );
  }
  for (const existing of deps.editor.getCurrentPageShapeIds()) {
    const shape = deps.editor.getShape(existing);
    if (shape?.type === 'frame' || shape?.type === 'group') continue;
    const bounds = deps.editor.getShapePageBounds(existing);
    if (bounds && overlaps(rect, bounds))
      throw new Error(
        'image would overlap existing content; reserve empty space before generating',
      );
  }
}

export function clearImageJobs(editor: Editor | null) {
  for (const [id, job] of jobs) {
    if (editor && job.editor !== editor) continue;
    for (const slot of job.slots) useAiGhostStore.getState().remove(slot.ghost);
    clearTimeout(job.timer);
    jobs.delete(id);
  }
}

export async function imageGeneration(
  deps: AiExecutorDeps,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (typeof args.job !== 'string' || !args.job || args.job.length > 80)
    throw new Error('invalid image generation job');
  const id = args.job;
  if (args.stage === 'prepare') {
    if (deps.readOnly()) throw new Error('the canvas is in view mode');
    if (jobs.has(id) || jobs.size >= 8)
      throw new Error('image generation queue is full or duplicated');
    if (!Array.isArray(args.images) || args.images.length < 1 || args.images.length > 5)
      throw new Error('image batch must contain 1–5 entries');
    const slots = args.images.map((raw: unknown) => {
      const item = raw as Record<string, unknown>;
      if (!item || typeof item !== 'object') throw new Error('invalid image slot');
      const { x, y, width, height } = item;
      if (
        ![x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v)) ||
        Number(width) < 64 ||
        Number(height) < 64 ||
        Number(width) > 2048 ||
        Number(height) > 2048
      )
        throw new Error('invalid image bounds');
      return {
        x: Number(x),
        y: Number(y),
        width: Number(width),
        height: Number(height),
        ghost: '',
        done: false,
      };
    });
    for (const [index, slot] of slots.entries()) {
      const rect = { x: slot.x, y: slot.y, w: slot.width, h: slot.height };
      assertSpace(deps, slot);
      for (const other of slots.slice(0, index))
        if (overlaps(rect, { x: other.x, y: other.y, w: other.width, h: other.height }))
          throw new Error('generated images must not overlap each other');
    }
    for (const [index, slot] of slots.entries())
      slot.ghost = useAiGhostStore.getState().push([
        {
          x: slot.x,
          y: slot.y,
          w: slot.width,
          h: slot.height,
          label: `Generating image ${index + 1} of ${slots.length}…`,
          purpose: 'image',
          pageId: deps.editor.getCurrentPageId(),
        },
      ]);
    const timer = setTimeout(
      () => {
        const job = jobs.get(id);
        if (job) {
          for (const slot of job.slots) useAiGhostStore.getState().remove(slot.ghost);
          jobs.delete(id);
        }
      },
      15 * 60 * 1000,
    );
    jobs.set(id, { editor: deps.editor, pageId: deps.editor.getCurrentPageId(), slots, timer });
    return { ready: true };
  }
  const job = jobs.get(id);
  if (!job || job.editor !== deps.editor)
    throw new Error('image generation canvas is no longer available');
  if (args.stage === 'finish') {
    for (const slot of job.slots) useAiGhostStore.getState().remove(slot.ghost);
    clearTimeout(job.timer);
    jobs.delete(id);
    return { finished: true };
  }
  if (job.pageId !== deps.editor.getCurrentPageId()) {
    throw new Error('image generation page is no longer available');
  }
  const slot = job.slots[Number(args.index)];
  if (!slot || !Number.isInteger(args.index)) throw new Error('invalid image slot');
  if (args.stage === 'check') {
    if (deps.readOnly()) throw new Error('the canvas is in view mode');
    assertSpace(deps, slot);
    return { ready: true };
  }
  if (args.stage === 'failed') {
    useAiGhostStore.getState().remove(slot.ghost);
    return { failed: true };
  }
  if (args.stage !== 'complete' || slot.done)
    throw new Error('invalid or repeated image completion');
  try {
    if (deps.readOnly()) throw new Error('the canvas is in view mode');
    if (
      typeof args.base64 !== 'string' ||
      args.base64.length > 24 * 1024 * 1024 ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(String(args.mime))
    )
      throw new Error('unsupported generated image');
    const src = `data:${args.mime};base64,${args.base64}`;
    const dimensions = await MediaHelpers.getImageAndDimensions(src);
    if (jobs.get(id) !== job || job.pageId !== deps.editor.getCurrentPageId() || deps.readOnly() || slot.done)
      throw new Error('image generation was closed before insertion');
    assertSpace(deps, slot);
    if (!(dimensions.w > 0 && dimensions.h > 0) || dimensions.w * dimensions.h > 16777216)
      throw new Error('generated image dimensions exceed the safety limit');
    const scale = Math.min(slot.width / dimensions.w, slot.height / dimensions.h);
    const w = dimensions.w * scale,
      h = dimensions.h * scale;
    const x = slot.x + (slot.width - w) / 2,
      y = slot.y + (slot.height - h) / 2;
    const assetId = AssetRecordType.createId();
    const shapeId = createShapeId();
    deps.editor.markHistoryStoppingPoint?.();
    deps.editor.run(() => {
      deps.editor.createAssets([
        {
          id: assetId,
          typeName: 'asset',
          type: 'image',
          props: {
            name: `generated-${id}-${Number(args.index) + 1}`,
            src,
            w: dimensions.w,
            h: dimensions.h,
            mimeType: String(args.mime),
            isAnimated: false,
          },
          meta: {},
        },
      ]);
      deps.editor.createShape({ id: shapeId, type: 'image', x, y, props: { assetId, w, h } });
    });
    slot.done = true;
    return { id: shapeId, asset_id: assetId, x, y, w, h };
  } finally {
    useAiGhostStore.getState().remove(slot.ghost);
  }
}
