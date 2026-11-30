import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { ShareKind } from '@/lib/ipc';
import { OORT_MAX_BYTES, type SharePreview } from '@/lib/oort-share';
import { prepareOortImport, type OortImportSelection } from '@/lib/oort-import';
import { errorText } from '@/lib/utils';

/** One file-selection flow for all three create/import forms. Preserve the
 * current selection/name on cancellation or failure; block submit on errors.
 * Async file reads never update a closed/unmounted form. */
export function useOortImport(kind: ShareKind, onSelected: (preview: SharePreview) => void) {
  const [selection, setSelection] = useState<OortImportSelection | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const choose = async (file?: File) => {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError('');
    try {
      let archive: string;
      let filename: string;
      if (isTauri()) {
        const path = await open({ multiple: false, filters: [{ name: `Oort ${kind}`, extensions: ['oort'] }] });
        if (!path || Array.isArray(path)) return;
        archive = await invoke<string>('read_oort_import', { path });
        filename = path.split(/[\\/]/).pop() ?? path;
      } else {
        if (!file) return;
        if (file.size > OORT_MAX_BYTES) throw new Error('This .oort file is larger than 64 MB.');
        archive = await file.text();
        filename = file.name;
      }
      if (!active.current) return;
      const next = prepareOortImport(archive, filename, kind);
      onSelected(next.preview);
      setSelection(next);
    } catch (e) {
      if (active.current) setError(errorText(e));
    } finally {
      pending.current = false;
      if (active.current) setLoading(false);
    }
  };

  const clear = () => {
    if (pending.current) return;
    setSelection(null);
    setError('');
  };

  return { selection, loading, error, choose, clear };
}

export type OortImportController = ReturnType<typeof useOortImport>;
