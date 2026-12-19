import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChapterCreateForm } from '@/components/forms/ChapterCreateForm';
import { useState } from 'react';

/** New-chapter dialog; fresh on every open so the form and its preset lists
 *  start clean. */
export function ChapterCreateDialog({
  notebookId,
  onCreated,
  onClose,
}: {
  notebookId: string;
  onCreated: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-[440px] m-10  overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New chapter</DialogTitle>
          <DialogDescription>
            Create a chapter or import a chapter .oort file beside its name.
          </DialogDescription>
        </DialogHeader>
        <ChapterCreateForm notebookId={notebookId} onCreated={onCreated} onCancel={onClose} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}
