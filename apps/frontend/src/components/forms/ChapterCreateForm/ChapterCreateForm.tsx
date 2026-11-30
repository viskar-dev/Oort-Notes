import { useEffect, type ReactNode } from 'react';
import { Controller } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useChapterCreateForm } from './useChapterCreateForm';
import { OortImportButton, OortImportStatus } from '@/components/forms/OortImportControl';

const labelClass = 'text-[13px] font-medium text-faint';
const errorClass = 'mt-1.5 text-[11px] text-destructive';

function SelectRow({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className={labelClass}>{label}</span>
        <div className="w-44 shrink-0">{children}</div>
      </div>
      {error && (
        <p role="alert" className={`${errorClass} text-right`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function ChapterCreateForm({
  notebookId,
  onCreated,
  onCancel,
  onBusyChange,
}: {
  notebookId: string;
  onCreated: () => void;
  onCancel: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const {
    form,
    name,
    uiPresets,
    serverError,
    isSubmitting,
    submit,
    importFile,
  } = useChapterCreateForm({ notebookId, onCreated });
  const importing = !!importFile.selection;
  const busy = isSubmitting || importFile.loading;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const nameError = form.formState.errors.name?.message;
  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-4 " noValidate>
      <div className=''>
        <label htmlFor="chapter-create-name" className={`${labelClass} mb-1.5 block`}>
          Name
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="chapter-create-name"
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'chapter-create-name-error' : undefined}
            {...form.register('name')}
            autoFocus
            disabled={busy}
            className="min-w-0 flex-1"
            placeholder="e.g. Graph Theory"
          />
          <OortImportButton kind="chapter" controller={importFile} disabled={isSubmitting} />
        </div>
        {nameError && (
          <p id="chapter-create-name-error" role="alert" className={errorClass}>
            {nameError}
          </p>
        )}
      </div>
      <OortImportStatus controller={importFile} disabled={isSubmitting} />

      {!importing && <SelectRow label="UI preset">
        <Controller
          control={form.control}
          name="uiPresetId"
          render={({ field }) => (
            <Select
              value={field.value}
              disabled={busy}
              onValueChange={(v) => field.onChange(v as unknown as string)}
              items={{
                '': 'tldraw defaults',
                ...Object.fromEntries(uiPresets.map((p) => [p.id, p.name])),
              }}
            >
              <SelectTrigger className="w-full" aria-label="UI preset">
                <SelectValue placeholder="tldraw defaults" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">tldraw defaults</SelectItem>
                {uiPresets.map((p) => (
                  <SelectItem key={p.id} value={p.id} label={p.name}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </SelectRow>}

      {serverError && (
        <div
          role="alert"
          className="rounded-lg border border-line bg-surface px-4 py-3 text-sm text-destructive"
        >
          {serverError}
        </div>
      )}

      <div className="mt-2 w-full flex justify-end items-center">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim() || busy || !!importFile.error}>
          {isSubmitting ? (importing ? 'Importing…' : 'Creating…') : (importing ? 'Import' : 'Create')}
        </Button>
      </div>
    </form>
  );
}
