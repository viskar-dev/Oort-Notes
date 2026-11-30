import { useState } from 'react';
import type { CreateTopicOptions } from '@/lib/ipc';
import { errorText } from '@/lib/utils';
import { toast } from 'sonner';
import { topicCreateFormSchema } from './topicCreateForm.schema';
import { useOortImport } from '@/hooks/use-oort-import';

/** Topic-create form logic: name draft, validation through the zod schema,
 *  the save guard and the parent's create call with its error display. */
export function useTopicCreateForm({
  onCreate,
  onImport,
  onClose,
  layout,
}: {
  onCreate: (name: string, layout: CreateTopicOptions) => Promise<void>;
  onImport: (archive: string, name: string) => Promise<void>;
  layout: CreateTopicOptions;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const importFile = useOortImport('topic', ({ name }) => setName(name));

  const valid = topicCreateFormSchema.safeParse({ name }).success;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || saving || importFile.loading || importFile.error) return;
    setSaving(true);
    setServerError(null);
    try {
      if (importFile.selection) await onImport(importFile.selection.archive, name.trim());
      else await onCreate(name.trim(), layout);
      setName('');
      onClose();
      toast.success(importFile.selection ? 'Topic imported' : 'Topic created', { description: name.trim() });
    } catch (err) {
      setServerError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return { name, setName, valid, saving, serverError, handleCreate, importFile };
}
