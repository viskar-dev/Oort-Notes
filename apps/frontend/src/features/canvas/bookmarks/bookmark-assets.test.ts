import { describe, expect, it, vi } from 'vitest';
import type { Editor, TLBookmarkAsset } from 'tldraw';
import { registerBookmarkAssets } from './bookmark-assets';

vi.mock('@/lib/ipc', () => ({ api: { unfurlBookmark: vi.fn() } }));

function setup(unfurl: Parameters<typeof registerBookmarkAssets>[1]) {
  const registerExternalAssetHandler = vi.fn();
  registerBookmarkAssets({
    registerExternalAssetHandler,
    getAssets: () => [],
    store: { listen: () => () => {} },
  } as unknown as Editor, unfurl);
  expect(registerExternalAssetHandler.mock.calls[0][0]).toBe('url');
  return registerExternalAssetHandler.mock.calls[0][1] as (input: { url: string }) => Promise<TLBookmarkAsset>;
}

describe('bookmark assets', () => {
  it('returns metadata and persistent image data with a stable asset id', async () => {
    const metadata = { title: 'Page', description: 'Description', image: 'data:image/png;base64,aGVsbG8=', favicon: '' };
    const handler = setup(vi.fn().mockResolvedValue(metadata));
    const asset = await handler({ url: 'https://example.com/' });
    expect(asset.type).toBe('bookmark');
    expect(asset.props).toEqual({ src: 'https://example.com/', ...metadata });
    expect((await handler({ url: 'https://example.com/' })).id).toBe(asset.id);
  });

  it('keeps offline and failed links usable without broken-image URLs', async () => {
    const handler = setup(vi.fn().mockRejectedValue(new Error('offline')));
    const asset = await handler({ url: 'https://example.com/' });
    expect(asset.props).toEqual({ src: 'https://example.com/', title: 'https://example.com/', description: '', image: '', favicon: '' });
  });

  it('deduplicates concurrent requests but permits retries afterwards', async () => {
    const unfurl = vi.fn().mockResolvedValue({ title: 'Page', description: '', image: '', favicon: '' });
    const handler = setup(unfurl);
    const first = handler({ url: 'https://example.com/' });
    const second = handler({ url: 'https://example.com/' });
    expect(first).toBe(second);
    await Promise.all([first, second]);
    expect(unfurl).toHaveBeenCalledTimes(1);
    await handler({ url: 'https://example.com/' });
    expect(unfurl).toHaveBeenCalledTimes(2);
  });
});
