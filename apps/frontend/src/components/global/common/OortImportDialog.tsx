import { useEffect, useId, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Upload } from 'lucide-react';
import { api, type Chapter, type Notebook, type ShareImportResult } from '@/lib/ipc';
import { OORT_MAX_BYTES, previewShare, type SharePreview } from '@/lib/oort-share';
import { errorText } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface ImportProps {
  notebookId?: string;
  chapterId?: string;
  onImported: (result: ShareImportResult) => void;
  onClose: () => void;
  onNotebookImport?: (archive: string, name: string) => Promise<void>;
}

export function OortImportPanel({ notebookId, chapterId, onImported, onClose, onNotebookImport }: ImportProps) {
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [archive, setArchive] = useState('');
  const [filename, setFilename] = useState('');
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [name, setName] = useState('');
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [destinationNotebook, setDestinationNotebook] = useState(notebookId ?? '');
  const [destinationChapter, setDestinationChapter] = useState(chapterId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const needsDestination = preview && preview.kind !== 'notebook';

  useEffect(() => {
    if (!needsDestination) return;
    let active = true;
    Promise.all([api.listNotebooks('all'), api.listNotebooks('archived')]).then(([all, archived]) => {
      if (active) setNotebooks([...new Map([...all, ...archived].map(n => [n.id, n])).values()]);
    }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [needsDestination]);

  useEffect(() => {
    if (preview?.kind !== 'topic' || !destinationNotebook) return;
    let active = true;
    api.listChapters(destinationNotebook).then(items => {
      if (active) setChapters(items);
    }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [preview?.kind, destinationNotebook]);

  const choose = async (file?: File) => {
    setBusy(true);
    setError('');
    try {
      let text: string;
      let label: string;
      if (isTauri()) {
        const path = await open({ multiple: false, filters: [{ name: 'Oort Notes', extensions: ['oort'] }] });
        if (!path || Array.isArray(path)) return;
        text = await invoke<string>('read_oort_import', { path });
        label = path.split(/[\\/]/).pop() ?? path;
      } else {
        if (!file) return;
        if (file.size > OORT_MAX_BYTES) throw new Error('This .oort file is larger than 64 MB.');
        text = await file.text();
        label = file.name;
      }
      const next = previewShare(text);
      setPreview(next);
      setName(next.name);
      setArchive(text);
      setFilename(label);
    } catch (e) {
      setArchive('');
      setPreview(null);
      setFilename('');
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const destination = preview?.kind === 'topic' ? destinationChapter : destinationNotebook;
  const valid = preview && name.trim() && (!needsDestination || destination) && !busy;
  const submit = async () => {
    if (!valid || !preview) return;
    setBusy(true);
    setError('');
    try {
      if (preview.kind === 'notebook' && onNotebookImport) {
        await onNotebookImport(archive, name.trim());
      } else {
        const result = await api.importShare(archive, needsDestination ? destination : undefined, name.trim());
        onImported(result);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <input ref={fileRef} type="file" accept=".oort" className="hidden" onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
      <Button variant="outline" className="h-20 border-dashed" disabled={busy} onClick={() => isTauri() ? void choose() : fileRef.current?.click()}>
        <Upload className="mr-2 h-4 w-4" />{filename || 'Choose a .oort file'}
      </Button>
      {preview && <p className="text-xs text-muted-foreground">Detected {preview.kind}. Imported content is copied with fresh IDs.</p>}
      <label htmlFor={inputId} className="text-xs text-muted-foreground">Import as</label>
      <Input id={inputId} value={name} disabled={!preview || busy} onChange={e => setName(e.target.value)} />
      {needsDestination && <>
        <label htmlFor={`${inputId}-notebook`} className="text-xs text-muted-foreground">Destination notebook</label>
        <select id={`${inputId}-notebook`} className="rounded-md border border-line bg-background p-2 text-sm" disabled={busy} value={destinationNotebook} onChange={e => { setDestinationNotebook(e.target.value); setDestinationChapter(''); setChapters([]); }}>
          <option value="">Choose a notebook</option>
          {notebooks.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select>
        {notebooks.length === 0 && <p className="text-xs text-muted-foreground">Create a notebook first if none are available.</p>}
      </>}
      {preview?.kind === 'topic' && <>
        <label htmlFor={`${inputId}-chapter`} className="text-xs text-muted-foreground">Destination chapter</label>
        <select id={`${inputId}-chapter`} className="rounded-md border border-line bg-background p-2 text-sm" disabled={busy || !destinationNotebook} value={destinationChapter} onChange={e => setDestinationChapter(e.target.value)}>
          <option value="">Choose a chapter</option>
          {chapters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {destinationNotebook && chapters.length === 0 && <p className="text-xs text-muted-foreground">Create a chapter in this notebook first if none are available.</p>}
      </>}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      <div className="mt-4 flex justify-end gap-2 border-t border-line pt-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={!valid} onClick={() => void submit()}>{busy ? 'Importing…' : `Import ${preview?.kind ?? '.oort'}`}</Button>
      </div>
    </div>
  );
}

export function OortImportDialog(props: ImportProps) {
  return (
    <Dialog open onOpenChange={next => !next && props.onClose()}>
      <DialogContent className="p-4">
        <DialogHeader>
          <DialogTitle>Import .oort</DialogTitle>
          <DialogDescription>Import a notebook, chapter, or topic. The file type is detected automatically.</DialogDescription>
        </DialogHeader>
        <OortImportPanel {...props} />
      </DialogContent>
    </Dialog>
  );
}
