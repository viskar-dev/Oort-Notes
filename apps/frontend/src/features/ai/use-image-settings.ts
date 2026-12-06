import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { errorText } from '@/lib/utils';
import { getImageSettings, saveImageSettings, type ImageSettings } from './image-ipc';
import { EMPTY_IMAGE_FORM, imageConfigFromForm, imageFormValues, imageSettingsSchema, type ImageSettingsFormValues } from './image-settings-form';

export function useImageSettings() {
  const [saved, setSaved] = useState<ImageSettings | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const fetching = useRef(false);
  const saving = useRef(false);
  const schema = useMemo(() => imageSettingsSchema(saved), [saved]);
  const form = useForm<ImageSettingsFormValues>({ resolver: zodResolver(schema), defaultValues: EMPTY_IMAGE_FORM });
  const { reset } = form;

  const load = useCallback(async (openAfter = false) => {
    if (fetching.current) return;
    fetching.current = true;
    setLoading(true);
    try {
      const settings = await getImageSettings();
      if (!active.current) return;
      setSaved(settings);
      if (openAfter) { reset(imageFormValues(settings.config)); setOpen(true); }
    } catch {
      if (active.current) toast.error('Could not load image settings. Try opening them again.');
    } finally {
      fetching.current = false;
      if (active.current) setLoading(false);
    }
  }, [reset]);

  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; };
  }, [load]);

  const openDialog = () => {
    if (busy || loading) return;
    if (!saved) { void load(true); return; }
    reset(imageFormValues(saved.config));
    setOpen(true);
  };
  const closeDialog = () => {
    if (saving.current) return;
    reset(saved ? imageFormValues(saved.config) : EMPTY_IMAGE_FORM);
    setOpen(false);
  };

  const submit = form.handleSubmit(async (values) => {
    if (!saved || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const next = await saveImageSettings(imageConfigFromForm(values), values.api_key.trim(), values.remove_key);
      if (!active.current) return;
      setSaved(next);
      reset(imageFormValues(next.config));
      setOpen(false);
      toast.success('Image settings saved');
    } catch (error) {
      if (active.current) toast.error('Could not save image settings', { description: errorText(error) });
    } finally {
      saving.current = false;
      if (active.current) setBusy(false);
    }
  }, (errors) => {
    const message = Object.values(errors).find((error) => typeof error?.message === 'string')?.message;
    toast.error(typeof message === 'string' ? message : 'Check the highlighted fields.');
  });

  return { saved, open, loading, busy, form, submit, openDialog, closeDialog };
}
