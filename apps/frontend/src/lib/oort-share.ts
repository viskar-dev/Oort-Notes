import { invoke, isTauri } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { toast } from 'sonner';
import { api, type ShareKind } from '@/lib/ipc';
import { errorText } from '@/lib/utils';

export interface SharePreview {
  kind: ShareKind;
  name: string;
}

export const OORT_MAX_BYTES = 64 * 1024 * 1024;

export function previewShare(text: string): SharePreview {
  const archive = JSON.parse(text) as {
    app?: unknown;
    kind?: unknown;
    format?: unknown;
    data?: Record<string, unknown>;
  } | null;
  const kind = archive?.kind;
  if (archive?.app !== 'oort-notes' || (kind !== 'notebook' && kind !== 'chapter' && kind !== 'topic')) {
    throw new Error('Choose a valid Oort notebook, chapter, or topic file.');
  }
  if (typeof archive.format !== 'number' || !Number.isInteger(archive.format) || archive.format < 1 || archive.format > 2) {
    throw new Error('Unsupported Oort format. Update Oort Notes to import this file.');
  }
  const rows = archive.data?.[`${kind}s`];
  if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0]?.name !== 'string' || !rows[0].name.trim()) {
    throw new Error('This Oort file is missing its content or name.');
  }
  return { kind, name: rows[0].name };
}

export async function exportOort(kind: ShareKind, item: { id: string; name: string }) {
  try {
    const archive = await api.exportShare(kind, item.id);
    const name = item.name.trim().replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ') || kind;
    const filename = `${name}-${kind}.oort`;
    if (isTauri()) {
      const path = await save({ defaultPath: filename, filters: [{ name: 'Oort Notes', extensions: ['oort'] }] });
      if (!path) return;
      await invoke('write_oort_export', { path: path.toLowerCase().endsWith('.oort') ? path : `${path}.oort`, contents: archive });
    } else {
      const url = URL.createObjectURL(new Blob([archive], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    }
    toast.success(`${kind[0].toUpperCase()}${kind.slice(1)} exported`);
  } catch (error) {
    toast.error(`Could not export ${kind}`, { description: errorText(error) });
  }
}
