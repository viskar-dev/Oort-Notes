import type { Editor, TLAsset, TLBookmarkAsset, TLBookmarkShape } from 'tldraw';

export const BOOKMARK_PREVIEW_VERSION = 2;
const VERSION_KEY = 'oortBookmarkPreviewVersion';

export function previewVersionMeta(success: boolean) {
  return { [VERSION_KEY]: success ? BOOKMARK_PREVIEW_VERSION : 0 };
}

function needsRefresh(asset: TLAsset): asset is TLBookmarkAsset {
  return asset.type === 'bookmark'
    && !!asset.props.src
    && asset.meta[VERSION_KEY] !== BOOKMARK_PREVIEW_VERSION
    && (!asset.props.image || asset.props.image === asset.props.src);
}

/** Repair only incomplete/invalid saved previews, not healthy existing cards.
 * tldraw reuses saved asset IDs on paste, bypassing the external asset handler.
 * Watch snapshot loads as well as the initial store; attempt each asset once
 * per mount, with a small queue and disposal/edit guards. */
export function repairBookmarkPreviews(
  editor: Editor,
  fetchAsset: (url: string) => Promise<TLBookmarkAsset>,
): () => void {
  const attempted = new Set<string>();
  const queue: TLBookmarkAsset[] = [];
  let active = 0;
  let disposed = false;

  async function refresh(original: TLBookmarkAsset) {
    try {
      if (!original.props.src) return;
      const fresh = await fetchAsset(original.props.src);
      // A different chapter may now be loaded, the editor may be disposed,
      // or the user may have changed/deleted the asset while we fetched it.
      if (disposed || editor.isDisposed || editor.getAsset(original.id) !== original) return;
      const succeeded = fresh.meta[VERSION_KEY] === BOOKMARK_PREVIEW_VERSION;
      const repaired: TLBookmarkAsset = succeeded
        ? { ...original, props: fresh.props, meta: { ...original.meta, ...fresh.meta } }
        : {
            ...original,
            props: {
              ...original.props,
              image: original.props.image === original.props.src ? '' : original.props.image,
              favicon: original.props.favicon === original.props.src ? '' : original.props.favicon,
            },
          };
      editor.run(() => {
        editor.updateAssets([repaired]);
        // tldraw 3 recalculates bookmark height when assetId changes, not when
        // an existing asset gains an image. Use its shape utility's sizing
        // hook so repaired short cards reveal the image and description.
        const shapes = editor.store.allRecords().filter((record): record is TLBookmarkShape =>
          record.typeName === 'shape' && record.type === 'bookmark'
          && 'assetId' in record.props && record.props.assetId === original.id);
        for (const shape of shapes) {
          const resized = editor.getShapeUtil(shape).onBeforeCreate?.(shape);
          if (resized) editor.updateShapes([resized]);
        }
      }, { history: 'ignore' });
    } finally {
      active--;
      drain();
    }
  }

  function drain() {
    while (!disposed && active < 2 && queue.length) {
      const asset = queue.shift()!;
      if (editor.getAsset(asset.id) !== asset) continue;
      active++;
      // fetchAsset normally returns a fallback on failure; still contain
      // unexpected adapter/editor errors so background repairs cannot reject.
      void refresh(asset).catch(() => {});
    }
  }

  function enqueue(asset: TLAsset) {
    if (!needsRefresh(asset) || attempted.has(asset.id)) return;
    attempted.add(asset.id);
    queue.push(asset);
    drain();
  }

  const stop = editor.store.listen(({ changes }) => {
    for (const record of Object.values(changes.added)) {
      if (record.typeName === 'asset') enqueue(record);
    }
    for (const [, record] of Object.values(changes.updated)) {
      if (record.typeName === 'asset') enqueue(record);
    }
  }, { scope: 'document' });
  editor.getAssets().forEach(enqueue);

  return () => {
    disposed = true;
    queue.length = 0;
    stop();
  };
}
