import { createShapeId } from 'tldraw';
import { buildIconSvg, loadIconSet } from '@/features/canvas/icon-finder/icon-data';
import type { AiExecutorDeps } from './executors';

const ICON_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function createLibraryIcons(
  deps: AiExecutorDeps,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(args.icons) || args.icons.length < 1 || args.icons.length > 24) {
    throw new Error('icons must contain 1–24 entries');
  }
  const entries = args.icons.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('each icon must be an object');
    const entry = value as Record<string, unknown>;
    if (typeof entry.icon !== 'string' || entry.icon.length > 160 || !ICON_ID.test(entry.icon)) {
      throw new Error('icon must be a prefix:name identifier from search_icons');
    }
    const { x, y } = entry;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y)
    ) {
      throw new Error('each icon needs finite measured x/y coordinates');
    }
    const w = entry.width ?? 56;
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 24 || w > 512) {
      throw new Error('icon width must be between 24 and 512');
    }
    const [prefix, name] = entry.icon.split(':');
    return { icon: entry.icon, prefix, name, x, y, w };
  });
  const groups = new Map<string, string[]>();
  for (const entry of entries)
    groups.set(entry.prefix, [...(groups.get(entry.prefix) ?? []), entry.name]);
  const sets = new Map(
    await Promise.all(
      [...groups].map(
        async ([prefix, names]) => [prefix, await loadIconSet(prefix, names)] as const,
      ),
    ),
  );
  const shapes = entries.map((entry) => {
    const built = buildIconSvg(sets.get(entry.prefix)!, entry.name);
    if (!built || !Number.isFinite(built.ratio) || built.ratio <= 0 || built.ratio > 32) {
      throw new Error(`icon artwork unavailable or invalid: ${entry.icon}`);
    }
    return {
      id: createShapeId(),
      type: 'icon' as const,
      x: entry.x,
      y: entry.y,
      props: {
        prefix: entry.prefix,
        name: entry.name,
        w: entry.w,
        h: entry.w * built.ratio,
        ...built,
      },
    };
  });
  if (deps.readOnly())
    throw new Error('the canvas is in view mode: turn off view mode to let the AI edit');
  deps.editor.run(() => {
    for (const shape of shapes) deps.editor.createShape(shape);
  });
  return {
    created: shapes.map((shape) => ({
      id: shape.id,
      icon: `${shape.props.prefix}:${shape.props.name}`,
      x: shape.x,
      y: shape.y,
      w: shape.props.w,
      h: shape.props.h,
    })),
  };
}
