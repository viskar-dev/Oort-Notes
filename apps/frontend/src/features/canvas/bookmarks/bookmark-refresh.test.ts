import { describe, expect, it, vi } from 'vitest';
import type { Editor, TLAsset, TLBookmarkAsset, TLBookmarkShape } from 'tldraw';
import { AssetRecordType } from 'tldraw';
import { BOOKMARK_PREVIEW_VERSION, previewVersionMeta, repairBookmarkPreviews } from './bookmark-refresh';

function bookmark(image = '', title = 'Instagram'): TLBookmarkAsset {
  return {
    id: AssetRecordType.createId('old'), typeName: 'asset', type: 'bookmark', meta: {},
    props: { src: 'https://www.instagram.com/', image, title, description: 'Original', favicon: '' },
  };
}

function setup(initial: TLBookmarkAsset[] = []) {
  const assets = new Map<string, TLAsset>(initial.map((a) => [a.id, a]));
  const shape = {
    id: 'shape:bookmark', typeName: 'shape', type: 'bookmark',
    props: { url: 'https://www.instagram.com/', assetId: 'asset:old', w: 300, h: 101 },
  } as TLBookmarkShape;
  let changed: (event: { changes: { added: Record<string, TLAsset>; updated: Record<string, [TLAsset, TLAsset]> } }) => void;
  const stop = vi.fn();
  const updateAssets = vi.fn((updates: TLAsset[]) => updates.forEach((a) => assets.set(a.id, a)));
  const updateShapes = vi.fn();
  const editor = {
    isDisposed: false,
    getAssets: () => [...assets.values()],
    getAsset: (id: string) => assets.get(id),
    updateAssets,
    updateShapes,
    getShapeUtil: () => ({ onBeforeCreate: (s: TLBookmarkShape) => ({ ...s, props: { ...s.props, h: 320 } }) }),
    run: (fn: () => void) => fn(),
    store: {
      allRecords: () => [shape],
      listen: (fn: typeof changed) => { changed = fn; return stop; },
    },
  } as unknown as Editor;
  return {
    editor, assets, updateAssets, updateShapes, stop,
    load(asset: TLAsset) {
      assets.set(asset.id, asset);
      changed({ changes: { added: { [asset.id]: asset }, updated: {} } });
    },
  };
}

const fresh = (): TLBookmarkAsset => ({
  ...bookmark('data:image/png;base64,aGVsbG8='),
  meta: previewVersionMeta(true),
});

describe('repair saved bookmark previews', () => {
  it('repairs saved webpage-as-image URLs and resizes the existing card', async () => {
    const asset = bookmark('https://www.instagram.com/');
    const env = setup([asset]);
    const fetchAsset = vi.fn().mockResolvedValue(fresh());
    repairBookmarkPreviews(env.editor, fetchAsset);
    await vi.waitFor(() => expect(env.updateAssets).toHaveBeenCalledTimes(1));
    expect(env.assets.get(asset.id)?.meta.oortBookmarkPreviewVersion).toBe(BOOKMARK_PREVIEW_VERSION);
    expect(env.updateShapes).toHaveBeenCalledWith([expect.objectContaining({ props: expect.objectContaining({ h: 320 }) })]);
  });

  it('repairs missing Instagram images in snapshots loaded after mount', async () => {
    const env = setup();
    const fetchAsset = vi.fn().mockResolvedValue(fresh());
    repairBookmarkPreviews(env.editor, fetchAsset);
    env.load(bookmark());
    await vi.waitFor(() => expect(env.updateAssets).toHaveBeenCalledTimes(1));
    expect(fetchAsset).toHaveBeenCalledWith('https://www.instagram.com/');
  });

  it('does not refetch valid cards or current-version text-only cards', () => {
    const complete = { ...bookmark(), meta: previewVersionMeta(true) };
    const env = setup([complete]);
    const fetchAsset = vi.fn();
    repairBookmarkPreviews(env.editor, fetchAsset);
    env.load({ ...bookmark('https://cdn.example.com/valid.png'), id: AssetRecordType.createId('healthy') });
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('does not overwrite a deleted or edited asset after an async fetch', async () => {
    const original = bookmark();
    const env = setup([original]);
    let resolve!: (asset: TLBookmarkAsset) => void;
    const fetchAsset = () => new Promise<TLBookmarkAsset>((r) => { resolve = r; });
    repairBookmarkPreviews(env.editor, fetchAsset);
    env.assets.set(original.id, { ...original, props: { ...original.props, title: 'User edit' } });
    resolve(fresh());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(env.updateAssets).not.toHaveBeenCalled();
  });

  it('unsubscribes and ignores requests completing after unmount', async () => {
    const env = setup([bookmark()]);
    let resolve!: (asset: TLBookmarkAsset) => void;
    const dispose = repairBookmarkPreviews(env.editor, () => new Promise((r) => { resolve = r; }));
    dispose();
    resolve(fresh());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(env.stop).toHaveBeenCalledOnce();
    expect(env.updateAssets).not.toHaveBeenCalled();
  });

  it('retains old metadata and removes invalid image URLs when offline', async () => {
    const original = bookmark('https://www.instagram.com/');
    const env = setup([original]);
    repairBookmarkPreviews(env.editor, async () => ({ ...bookmark(), meta: previewVersionMeta(false) }));
    await vi.waitFor(() => expect(env.updateAssets).toHaveBeenCalledTimes(1));
    const updated = env.assets.get(original.id) as TLBookmarkAsset;
    expect(updated.props.title).toBe('Instagram');
    expect(updated.props.description).toBe('Original');
    expect(updated.props.image).toBe('');
  });
});
