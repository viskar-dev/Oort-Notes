import { useState } from 'react';
import { useOortImport } from '@/hooks/use-oort-import';
import { errorText } from '@/lib/utils';

export interface NotebookCreateInput {
  name: string;
  label: string;
  description: string;
}

/** Notebook-create form logic: the three draft fields, the save guard and
 *  the submit contract. */
export function useNotebookCreateForm({
  onSave,
  onImport,
}: {
  onSave: (input: NotebookCreateInput) => Promise<void>;
  onImport: (archive: string, name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<NotebookCreateInput>({ name: '', label: '', description: '' });
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState('');
  const importFile = useOortImport('notebook', ({ name }) => setDraft((previous) => ({ ...previous, name })));
  const valid = draft.name.trim() !== '';

  const setField = (field: keyof NotebookCreateInput) => (value: string) =>
    setDraft((prev) => ({ ...prev, [field]: value }));

  const submit = async () => {
    if (!valid || saving || importFile.loading || importFile.error) return;
    setSaving(true);
    setServerError('');
    try {
      if (importFile.selection) {
        await onImport(importFile.selection.archive, draft.name.trim());
      } else await onSave({
        name: draft.name.trim(),
        label: draft.label.trim(),
        description: draft.description.trim(),
      });
    } catch (e) {
      setServerError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return { draft, setField, saving, valid, submit, importFile, serverError };
}
