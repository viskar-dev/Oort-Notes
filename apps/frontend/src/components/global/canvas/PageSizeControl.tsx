import { useState } from 'react';
import type { Editor } from 'tldraw';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/utils';
import { useCameraTick } from '@/hooks/canvas/use-camera-tick';
import { MAX_PAGE_DIMENSION, MIN_PAGE_DIMENSION, scaledPageSize, type PageSize } from '@/features/canvas/page-size';

export function PageSizeControl({ getEditor, size, base, busy, onApply }: {
  getEditor: () => Editor | null;
  size: PageSize;
  base: PageSize;
  busy: boolean;
  onApply: (size: PageSize) => Promise<void>;
}) {
  useCameraTick(getEditor);
  const [draft, setDraft] = useState(() => String(Math.round(size.width / base.width * 100)));
  const minimum = Math.max(50, Math.ceil(Math.max(MIN_PAGE_DIMENSION / base.width, MIN_PAGE_DIMENSION / base.height) * 100));
  const maximum = Math.min(400, Math.floor(Math.min(MAX_PAGE_DIMENSION / base.width, MAX_PAGE_DIMENSION / base.height) * 100));
  const percent = Number(draft);
  let next: PageSize | null = null;
  if (draft.trim() && percent >= minimum && percent <= maximum) {
    try { next = scaledPageSize(base, percent); } catch { /* Invalid draft stays editable. */ }
  }
  const changed = next && (next.width !== size.width || next.height !== size.height);

  return <fieldset disabled={busy || !getEditor()} className="mb-4 min-w-0 space-y-2 border-b border-line pb-4">
    <div className="flex items-center justify-between gap-2">
      <label htmlFor="canvas-page-size" className="text-[13px] font-medium text-muted-foreground">Page size</label>
      <span className="text-[11px] tabular-nums text-muted-foreground">{size.width} × {size.height}</span>
    </div>
    <input id="canvas-page-size" type="range" min={minimum} max={maximum} step={1}
      value={Number.isFinite(percent) ? Math.min(maximum, Math.max(minimum, percent)) : 100}
      onChange={(event) => setDraft(event.target.value)} className="block h-5 w-full cursor-pointer accent-primary" />
    <div className="flex items-center justify-between gap-2">
      <Button type="button" variant="ghost" size="xs" onClick={() => setDraft('100')}>Original size</Button>
      <span className="relative">
        <Input type="number" aria-label="Page size percentage" min={minimum} max={maximum} step={1}
          value={draft} onChange={(event) => setDraft(event.target.value)} className="h-8 w-24 pr-6 text-right tabular-nums"
          onKeyDown={(event) => event.stopPropagation()} />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-muted-foreground">%</span>
      </span>
    </div>
    <Button type="button" size="sm" className="w-full" disabled={busy || !changed}
      onClick={() => {
        if (!next) return;
        void onApply(next).catch((error) => toast.error('Page size was not changed', { description: errorText(error) }));
      }}>{busy ? 'Applying…' : 'Apply size'}</Button>
  </fieldset>;
}
