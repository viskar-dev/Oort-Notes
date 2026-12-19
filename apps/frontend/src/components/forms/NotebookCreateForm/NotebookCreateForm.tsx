import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { OortImportButton, OortImportStatus } from '@/components/forms/OortImportControl';
import { useNotebookCreateForm, type NotebookCreateInput } from './useNotebookCreateForm';

export function NotebookCreateForm({ onSave, onImport, onCancel, onBusyChange }: {
  onSave: (input: NotebookCreateInput) => Promise<void>;
  onImport: (archive: string, name: string) => Promise<void>;
  onCancel: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { draft, setField, saving, valid, submit, importFile, serverError } = useNotebookCreateForm({ onSave, onImport });
  const importing = !!importFile.selection;
  const busy = saving || importFile.loading;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="nb-create-name" className="text-xs font-medium text-muted-foreground">Name</label>
        <div className="flex items-center gap-2">
          <Input id="nb-create-name" value={draft.name} disabled={busy}
            onChange={(event) => setField('name')(event.target.value)}
            placeholder="e.g. Physics" autoFocus className="min-w-0 flex-1 rounded-sm border border-line placeholder:text-xs" />
          <OortImportButton kind="notebook" controller={importFile} disabled={saving} />
        </div>
      </div>
      <OortImportStatus controller={importFile} disabled={saving} />
      {!importing && <>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="nb-create-label" className="text-xs font-medium text-muted-foreground">Label (optional tag on the card)</label>
          <Input id="nb-create-label" value={draft.label} disabled={busy} onChange={(event) => setField('label')(event.target.value)}
            placeholder="e.g. PHYS" className="rounded-sm border-line placeholder:text-xs" />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="nb-create-description" className="text-xs font-medium text-muted-foreground">Description</label>
          <Input id="nb-create-description" value={draft.description} disabled={busy} onChange={(event) => setField('description')(event.target.value)}
            placeholder="Optional" className="rounded-sm border-line placeholder:text-xs" />
        </div>
      </>}
      {serverError && <p role="alert" className="text-xs text-destructive">{serverError}</p>}
      <div className="mt-4 flex w-full items-center justify-end border-t border-line p-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!valid || busy || !!importFile.error}>
          {saving ? (importing ? 'Importing…' : 'Creating…') : (importing ? 'Import' : 'Create')}
        </Button>
      </div>
    </form>
  );
}
