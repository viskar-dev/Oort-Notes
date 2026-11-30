import { useRef } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { FileUp, Loader2, X } from 'lucide-react';
import type { ShareKind } from '@/lib/ipc';
import type { OortImportController } from '@/hooks/use-oort-import';
import { Button } from '@/components/ui/button';

export function OortImportButton({ kind, controller, disabled }: {
  kind: ShareKind;
  controller: OortImportController;
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const label = `Import ${kind} from .oort`;
  return <>
    <input ref={input} type="file" accept=".oort" className="hidden" disabled={disabled || controller.loading}
      aria-label={`${kind} .oort file`}
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void controller.choose(file);
      }} />
    <Button type="button" variant="outline" size="icon" aria-label={label} title={label}
      disabled={disabled || controller.loading}
      onClick={() => isTauri() ? void controller.choose() : input.current?.click()}>
      {controller.loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <FileUp className="size-4" aria-hidden="true" />}
    </Button>
  </>;
}

export function OortImportStatus({ controller, disabled }: { controller: OortImportController; disabled: boolean }) {
  return <>
    {controller.selection && <div className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-xs text-muted-foreground">
      <div className="min-w-0 flex-1">
        <p className="truncate" title={controller.selection.filename}>{controller.selection.filename}</p>
        <p className="mt-1">Content and settings will be imported. You can edit the name above.</p>
      </div>
      <Button type="button" variant="ghost" size="icon" aria-label="Remove import file" title="Return to creating without a file"
        disabled={disabled || controller.loading} onClick={controller.clear}>
        <X className="size-3.5" aria-hidden="true" />
      </Button>
    </div>}
    {controller.error && <div className="flex items-center gap-2">
      <p role="alert" className="flex-1 text-xs text-destructive">{controller.error}</p>
      {!controller.selection && <Button type="button" variant="ghost" size="icon" aria-label="Dismiss import error"
        disabled={disabled || controller.loading} onClick={controller.clear}>
        <X className="size-3.5" aria-hidden="true" />
      </Button>}
    </div>}
    {controller.loading && <p role="status" className="text-xs text-muted-foreground">Reading .oort file…</p>}
  </>;
}
