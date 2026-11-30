import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema';
import { api, type UiPreset } from '@/lib/ipc';
import { errorText } from '@/lib/utils';
import { toast } from 'sonner';
import { useOortImport } from '@/hooks/use-oort-import';
import {
  chapterCreateFormSchema,
  type ChapterCreateFormValues,
} from './chapterCreateForm.schema';

/** Chapter-create form logic: the preset option lists (fetched once per
 *  mount: the dialog mounts fresh on every open), validation via the zod
 *  schema, the create call and its server errors. */
export function useChapterCreateForm({
  notebookId,
  onCreated,
}: {
  notebookId: string;
  onCreated: () => void;
}) {
  const [uiPresets, setUiPresets] = useState<UiPreset[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .listUiPresets()
      .then((p) => {
        if (!cancelled) setUiPresets(p);
      })
      .catch(() => {
        if (!cancelled) setUiPresets([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const form = useForm<ChapterCreateFormValues>({
    resolver: standardSchemaResolver(chapterCreateFormSchema),
    defaultValues: { name: '', uiPresetId: '' },
  });

  const name = form.watch('name');
  const importFile = useOortImport('chapter', ({ name }) => {
    form.setValue('name', name, { shouldValidate: true, shouldDirty: true });
  });

  const submit = form.handleSubmit(async (values) => {
    if (importFile.loading || importFile.error) return;
    setServerError(null);
    try {
      if (importFile.selection) {
        await api.importShare(importFile.selection.archive, notebookId, values.name.trim());
      } else await api.createChapter(notebookId, values.name.trim(), 'infinite', {
        uiPresetId: values.uiPresetId || undefined,
      });
      onCreated();
      toast.success(importFile.selection ? 'Chapter imported' : 'Chapter created', { description: values.name.trim() });
    } catch (e) {
      setServerError(errorText(e));
    }
  });

  return {
    form,
    name,
    uiPresets,
    serverError,
    importFile,
    isSubmitting: form.formState.isSubmitting,
    submit,
  };
}
