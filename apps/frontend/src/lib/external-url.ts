import { invoke } from '@tauri-apps/api/core';

/** Native navigation is validated here and again at the command boundary.
 * Do not pass arbitrary document-controlled URI schemes to the OS opener. */
export function websiteUrl(raw: string): string {
  if (raw.length > 8192) throw new Error('Website URL is too long');
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('Only HTTP and HTTPS website links can be opened');
  }
  return url.href;
}

export async function openWebsiteInBrowser(raw: string): Promise<void> {
  await invoke('open_external_url', { url: websiteUrl(raw) });
}
