import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { httpTransport, BASE } from './http';
import { tauriTransport } from './tauri';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('bookmark preview transports', () => {
  const metadata = { title: 'Page', description: 'Text', image: '', favicon: '' };

  it('uses the desktop command and typed metadata contract', async () => {
    vi.mocked(invoke).mockResolvedValue(metadata);
    expect(await tauriTransport.unfurlBookmark('https://example.com/')).toEqual(metadata);
    expect(invoke).toHaveBeenCalledWith('bookmark_unfurl', { url: 'https://example.com/' });
  });

  it('posts URLs in JSON rather than query strings with a client deadline', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => metadata });
    vi.stubGlobal('fetch', fetch);
    const url = 'https://example.com/?private=value&other=two';
    expect(await httpTransport.unfurlBookmark(url)).toEqual(metadata);
    expect(fetch).toHaveBeenCalledWith(`${BASE}/api/bookmarks/unfurl`, expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ url }),
      signal: expect.any(AbortSignal),
    }));
  });

  it('propagates origin errors to the canvas fallback', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    await expect(httpTransport.unfurlBookmark('https://example.com/')).rejects.toThrow('HTTP 502');
  });
});
