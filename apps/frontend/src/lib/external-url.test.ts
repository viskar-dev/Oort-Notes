import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { openWebsiteInBrowser, websiteUrl } from './external-url';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

describe('external website navigation', () => {
  it('opens validated URLs through the native browser command', async () => {
    await openWebsiteInBrowser('https://www.youtube.com/');
    expect(invoke).toHaveBeenCalledWith('open_external_url', { url: 'https://www.youtube.com/' });
  });

  it('rejects unsafe schemes and credentials', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'file:///secret', 'ms-settings:privacy', 'not a URL', 'https://user:pass@example.com/']) {
      expect(() => websiteUrl(url)).toThrow();
    }
    expect(() => websiteUrl(`https://example.com/${'x'.repeat(8192)}`)).toThrow();
    expect(websiteUrl('http://localhost:3000/')).toBe('http://localhost:3000/');
  });
});
