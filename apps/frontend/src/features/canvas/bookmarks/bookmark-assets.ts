import { AssetRecordType, getHashForString, type Editor, type TLBookmarkAsset } from 'tldraw';
import { api, type BookmarkMetadata } from '@/lib/ipc';
import { previewVersionMeta, repairBookmarkPreviews } from './bookmark-refresh';

type Unfurl = (url: string) => Promise<BookmarkMetadata>;

/** Keep embed detection and bookmark placement in tldraw; override only the
 * metadata fetch. In-flight requests are shared per editor, not cached forever
 * in the UI. A failed fetch still creates a usable link card without fake images. */
export function registerBookmarkAssets(editor: Editor, unfurl: Unfurl = api.unfurlBookmark) {
  const pending = new Map<string, Promise<TLBookmarkAsset>>();

  const fetchAsset = (url: string) => {
    const existing = pending.get(url);
    if (existing) return existing;

    const request = createBookmarkAsset(url, unfurl).finally(() => pending.delete(url));
    pending.set(url, request);
    return request;
  };
  editor.registerExternalAssetHandler('url', ({ url }) => fetchAsset(url));
  return repairBookmarkPreviews(editor, fetchAsset);
}

async function createBookmarkAsset(url: string, unfurl: Unfurl): Promise<TLBookmarkAsset> {
  let metadata: BookmarkMetadata | undefined;
  try {
    metadata = await unfurl(url);
  } catch {
    // Offline, blocked origins, and missing metadata are normal for bookmarks.
    // Do not log pasted URLs: they can include private query parameters.
  }
  return {
    id: AssetRecordType.createId(getHashForString(url)),
    typeName: 'asset',
    type: 'bookmark',
    props: {
      src: url,
      title: metadata?.title || url,
      description: metadata?.description ?? '',
      image: metadata?.image ?? '',
      favicon: metadata?.favicon ?? '',
    },
    meta: previewVersionMeta(!!metadata),
  };
}
