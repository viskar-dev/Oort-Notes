import { useEffect, useRef } from 'react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { UiPreset } from '@/lib/ipc';
import type { Editor } from 'tldraw';
import { PageSizeControl } from './PageSizeControl';
import type { PageSize } from '@/features/canvas/page-size';

/** The canvas settings popover (opened from the top bar): page padding and
 *  content boundary for finite topics, the chapter's UI preset and the
 *  toolbar's idle behavior. It closes on outside clicks, excluding the top
 *  bar's settings button which toggles it itself. */
export function CanvasSettingsCard({
  open,
  onClose,
  isFiniteTopic,
  pagePadding,
  contentInset,
  onPaddingChange,
  onInsetChange,
  chapterPresetId,
  uiPresets,
  onApplyPreset,
  autoHideToolbar,
  onAutoHideToolbarChange,
  getEditor,
  pageSize,
  basePageSize,
  resizingPage,
  onPageSizeChange,
}: {
  open: boolean;
  onClose: () => void;
  isFiniteTopic: boolean;
  pagePadding: number;
  contentInset: number;
  onPaddingChange: (value: number) => void;
  onInsetChange: (value: number) => void;
  chapterPresetId: string;
  uiPresets: UiPreset[];
  onApplyPreset: (id: string) => void;
  autoHideToolbar: boolean;
  onAutoHideToolbarChange: (value: boolean) => void;
  getEditor: () => Editor | null;
  pageSize: PageSize;
  basePageSize: PageSize;
  resizingPage: boolean;
  onPageSizeChange: (size: PageSize) => Promise<void>;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (cardRef.current?.contains(target)) return;
      // the toolbar's settings button toggles the card itself
      if (target.closest?.('[data-settings-toggle]')) return;
      // Base-UI portals the select's popup to document.body, outside the
      // card: a pointerdown inside it is the select completing its own
      // choice, not an outside click. Closing here would unmount the popup
      // mid-gesture and the selection would never commit.
      if (target.closest?.('[data-slot="select-content"]')) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={cardRef}
      className="absolute right-4 top-2 z-30 max-h-[calc(100dvh-5rem)] w-64 overflow-x-hidden overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-xl"
    >
      <div className="mb-3 text-sm font-semibold">Settings</div>
      {isFiniteTopic && (
        <>
          <PageSizeControl getEditor={getEditor} size={pageSize} base={basePageSize} busy={resizingPage} onApply={onPageSizeChange} />
          <label className="mb-1.5 block text-[13px] font-medium text-muted-foreground">
            Page padding (px)
          </label>
          <Input
            type="number"
            min={0}
            max={200}
            value={pagePadding}
            onChange={(e) => onPaddingChange(Number(e.target.value))}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Gap between the sheet and the viewport edges. Sheets always stay
            centered in the available area.
          </p>
          <label className="mb-1.5 mt-4 block text-[13px] font-medium text-muted-foreground">
            Content boundary (px)
          </label>
          <Input
            type="number"
            min={0}
            max={200}
            value={contentInset}
            onChange={(e) => onInsetChange(Number(e.target.value))}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Inner margin of the sheet: how close shapes and text may come
            to the page edge before they clamp and wrap.
          </p>
        </>
      )}
      <label className="mb-1.5 mt-4 block text-[13px] font-medium text-muted-foreground">
        UI preset
      </label>
      <Select
        value={chapterPresetId || 'none'}
        // Base-UI renders the raw value in the trigger unless Root knows
        // the items; passing the map makes the trigger show names
        items={{ none: "Oort's defaults", ...Object.fromEntries(uiPresets.map((p) => [p.id, p.name])) }}
        onValueChange={(v) => {
          if (v === null) return;
          onApplyPreset(v === 'none' ? '' : v);
        }}
      >
        <SelectTrigger className="w-full">
          <SelectValue placeholder="Oort's defaults" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Oort's defaults</SelectItem>
          {uiPresets.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="mt-2 text-xs text-muted-foreground">
        Applies this preset to the chapter immediately and keeps it for
        future sessions. Manage presets in Settings → Presets.
      </p>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
        <div className="min-w-0">
          <label
            htmlFor="canvas-auto-hide-toolbar"
            className="block text-[13px] font-medium text-muted-foreground"
          >
            Auto-hide toolbar
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            Fades the toolbar while you're not using it.
          </p>
        </div>
        <Switch
          id="canvas-auto-hide-toolbar"
          checked={autoHideToolbar}
          onCheckedChange={onAutoHideToolbarChange}
        />
      </div>
    </div>
  );
}
