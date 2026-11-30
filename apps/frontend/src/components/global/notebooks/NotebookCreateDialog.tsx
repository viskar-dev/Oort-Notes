import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NotebookCreateForm } from '@/components/forms/NotebookCreateForm';

/** New-notebook dialog; fresh on every open (mounted only while creating). */
export function NotebookCreateDialog({
  onCreate,
  onImport,
  onClose,
}: {
  onCreate: (input: { name: string; label: string; description: string }) => Promise<void>;
  onImport: (archive: string, name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="p-4">
        <DialogHeader>
          <DialogTitle>New notebook</DialogTitle>
          <DialogDescription className="text-xs">
            Create a notebook or import a notebook .oort file beside its name.
          </DialogDescription>
        </DialogHeader>

        <NotebookCreateForm onSave={onCreate} onImport={onImport} onCancel={onClose} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}
