import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'react';
import { api, type CreateTopicOptions, type PagePreset } from '@/lib/ipc';
import { CanvasTypeIcon } from '@/components/global/chapters/CanvasTypeIcon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTopicCreateForm } from './useTopicCreateForm';
import { DEFAULT_FINITE_PRESET, finiteCanvasPresetOptions } from './finite-canvas-presets';
import { FiniteCanvasPresetLabel } from './FiniteCanvasPresetLabel';
import { OortImportButton, OortImportStatus } from '@/components/forms/OortImportControl';

/** New-topic dialog; mounted only while open, so the draft starts empty.
 *  The page supplies `onCreate` (which appends + reloads) and rejects to
 *  keep the dialog open with its error. */
export function TopicCreateForm({
  open,
  onOpenChange,
  onCreate,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string, layout: CreateTopicOptions) => Promise<void>;
  onImport: (archive: string, name: string) => Promise<void>;
}) {
  const [canvasType, setCanvasType] = useState<CreateTopicOptions['canvas_type']>('infinite');
  const [presetId, setPresetId] = useState(DEFAULT_FINITE_PRESET);
  const [presets, setPresets] = useState<PagePreset[]>([]);
  const [presetError, setPresetError] = useState(false);
  const presetOptions = finiteCanvasPresetOptions(presets);
  const selectedPreset = presetOptions.find((preset) => preset.id === presetId) ?? presetOptions[0];
  useEffect(() => {
    let cancelled = false;
    void api.listPagePresets().then(
      (items) => { if (!cancelled) setPresets(items); },
      () => { if (!cancelled) setPresetError(true); },
    );
    return () => { cancelled = true; };
  }, []);
  const { name, setName, valid, saving, serverError, handleCreate, importFile } = useTopicCreateForm({
    onCreate,
    onImport,
    layout: { canvas_type: canvasType, page_preset_id: canvasType === 'page' ? presetId : undefined },
    onClose: () => onOpenChange(false),
  });
  const importing = !!importFile.selection;
  const busy = saving || importFile.loading;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-[440px]">
        <DialogHeader>
          <DialogTitle>New topic</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleCreate} className="flex flex-col gap-4" noValidate>
          <div>
            <label htmlFor="topic-create-name" className="mb-1.5 block text-[13px] font-medium text-faint">
              Name
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="topic-create-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                disabled={busy}
                className="min-w-0 flex-1"
                placeholder="e.g. Kosaraju's Two-Pass Algorithm"
              />
              <OortImportButton kind="topic" controller={importFile} disabled={saving} />
            </div>
          </div>
          <OortImportStatus controller={importFile} disabled={saving} />

          {!importing && <fieldset disabled={busy}>
            <legend className="mb-1.5 text-[13px] font-medium text-faint">Canvas type</legend>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-line p-1">
              {(['infinite', 'page'] as const).map((type) => (
                <label key={type} className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-2 text-[13px] text-faint has-checked:bg-raised has-checked:text-ink has-focus-visible:ring-2 has-focus-visible:ring-primary">
                  <input className="sr-only" type="radio" name="topic-canvas-type" checked={canvasType === type} onChange={() => setCanvasType(type)} />
                  <CanvasTypeIcon type={type} />
                  {type === 'page' ? 'Finite' : 'Infinite'}
                </label>
              ))}
            </div>
          </fieldset>}

          {!importing && canvasType === 'page' && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-faint">Page size</span>
              <Select value={presetId} onValueChange={(value) => setPresetId(value || DEFAULT_FINITE_PRESET)}
                disabled={busy}
                items={Object.fromEntries(presetOptions.map((p) => [p.id, p.label]))}>
                <SelectTrigger aria-label="Page size" className="w-44">
                  <SelectValue><FiniteCanvasPresetLabel option={selectedPreset} /></SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {presetOptions.map((preset) => (
                    <SelectItem key={preset.id} value={preset.id} label={preset.label}>
                      <FiniteCanvasPresetLabel option={preset} />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!importing && canvasType === 'page' && presetError && <p className="text-xs text-faint">Ratio presets are unavailable. A4 Portrait can still be used.</p>}

          {serverError && (
            <div role="alert" className="rounded-lg border border-line bg-surface px-4 py-3 text-sm text-destructive">
              {serverError}
            </div>
          )}

          <div className="mt-2 flex w-full justify-end items-center">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || busy || !!importFile.error}>
              {saving ? (importing ? 'Importing…' : 'Creating…') : (importing ? 'Import' : 'Create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
