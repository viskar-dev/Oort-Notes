import { Controller } from 'react-hook-form';
import { ImagePlus, Loader2, Settings2, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useImageSettings } from '../use-image-settings';

const ADAPTERS = { openai: 'OpenAI Images', openai_compatible: 'OpenAI-compatible' };
const labelClass = 'text-[13px] font-medium text-muted-foreground';
const controlClass = 'h-9 rounded-md bg-background text-sm text-foreground shadow-none';

export function AiImageSettings() {
  const { saved, open, loading, busy, form, submit, openDialog, closeDialog } = useImageSettings();
  const useApiKey = form.watch('use_api_key');
  const removeKey = form.watch('remove_key');

  return <section className="border-t border-line pt-5" aria-label="Image generation settings" aria-busy={loading}>
    <div className="flex items-center gap-3">
      <ImagePlus className="size-[18px] text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
      <h2 className="flex-1 text-sm font-medium text-foreground">Image generation</h2>
      <span className="text-xs text-muted-foreground">{saved?.config.enabled ? 'Enabled' : 'Disabled'}</span>
      <Button type="button" variant="ghost" size="icon" aria-label="Configure image generation" title="Configure image generation"
        disabled={loading || busy} onClick={openDialog}>
        {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Settings2 className="size-4" aria-hidden="true" />}
      </Button>
    </div>

    <Dialog open={open} onOpenChange={(next) => { if (!busy) { if (next) openDialog(); else closeDialog(); } }}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden p-5 sm:max-w-[440px]">
        <DialogHeader className="shrink-0"><DialogTitle className="text-base font-semibold">Image generation</DialogTitle></DialogHeader>
        <form noValidate onSubmit={submit} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4" aria-label="Image generation configuration">
          {/* One scroll owner. The padding reserves the shared Switch's
              extended ::after hit area and input focus rings; without it,
              invisible controls create false horizontal/vertical overflow. */}
          <div data-testid="image-settings-scroll" className="-mx-3 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto px-3 py-2">
          <fieldset disabled={busy} className="min-w-0">
            <FieldGroup className="gap-4">
              <Controller name="enabled" control={form.control} render={({ field }) => (
                <Field orientation="horizontal" className="min-h-9 border-b border-line pb-3">
                  <FieldLabel htmlFor="image-enabled" className="flex-1 text-sm font-medium text-foreground">Enable image generation</FieldLabel>
                  <Switch id="image-enabled" name={field.name} checked={field.value} onCheckedChange={field.onChange} />
                </Field>
              )} />

              <Controller name="adapter" control={form.control} render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid} className="gap-2">
                  <FieldLabel htmlFor="image-adapter" className={labelClass}>Provider</FieldLabel>
                  <Select items={ADAPTERS} name={field.name} value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger ref={field.ref} onBlur={field.onBlur} id="image-adapter" className={`w-full ${controlClass}`}
                      aria-invalid={fieldState.invalid} aria-describedby={fieldState.error ? 'image-adapter-error' : undefined}><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(ADAPTERS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
                  </Select>
                  {fieldState.error && <span id="image-adapter-error" className="sr-only">{fieldState.error.message}</span>}
                </Field>
              )} />

              <Controller name="endpoint" control={form.control} render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid} className="gap-2">
                  <FieldLabel htmlFor="image-endpoint" className={labelClass}>Request URL</FieldLabel>
                  <Input {...field} id="image-endpoint" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                    className={controlClass} aria-invalid={fieldState.invalid} aria-describedby={fieldState.error ? 'image-endpoint-error' : undefined}
                    placeholder="https://api.openai.com/v1/images/generations" />
                  {fieldState.error && <span id="image-endpoint-error" className="sr-only">{fieldState.error.message}</span>}
                </Field>
              )} />

              <Controller name="model" control={form.control} render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid} className="gap-2">
                  <FieldLabel htmlFor="image-model" className={labelClass}>Model</FieldLabel>
                  <Input {...field} id="image-model" autoComplete="off" autoCapitalize="off" spellCheck={false} className={controlClass}
                    aria-invalid={fieldState.invalid} aria-describedby={fieldState.error ? 'image-model-error' : undefined} />
                  {fieldState.error && <span id="image-model-error" className="sr-only">{fieldState.error.message}</span>}
                </Field>
              )} />

              <div className="space-y-3 border-t border-line pt-4">
                <Controller name="use_api_key" control={form.control} render={({ field }) => (
                  <Field orientation="horizontal" className="min-h-8">
                    <FieldLabel htmlFor="image-auth" className="flex-1 text-[13px] font-medium text-foreground">Use API key</FieldLabel>
                    <Switch id="image-auth" name={field.name} checked={field.value} onCheckedChange={(checked) => {
                      field.onChange(checked);
                      if (!checked) form.setValue('api_key', '');
                    }} />
                  </Field>
                )} />
                {useApiKey && <Controller name="api_key" control={form.control} render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid} className="gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor="image-key" className={labelClass}>API key</FieldLabel>
                      {saved?.has_key && <Button type="button" size="icon-xs" variant="ghost"
                        aria-label={removeKey ? 'Keep saved API key' : 'Remove saved API key'} title={removeKey ? 'Keep saved API key' : 'Remove saved API key'}
                        onClick={() => {
                          form.setValue('remove_key', !removeKey);
                          form.setValue('api_key', '');
                          if (!removeKey) form.setValue('enabled', false);
                          toast.info(removeKey ? 'The saved key will be kept.' : 'The saved key will be removed when you save.');
                        }}>{removeKey ? <Undo2 className="size-3.5" /> : <Trash2 className="size-3.5" />}</Button>}
                    </div>
                    <Input {...field} id="image-key" type="password" autoComplete="new-password" className={controlClass}
                      aria-invalid={fieldState.invalid} aria-describedby={fieldState.error ? 'image-key-error' : undefined}
                      placeholder={saved?.has_key && !removeKey ? 'Leave blank to keep saved key' : 'Enter API key'}
                      onChange={(event) => { field.onChange(event); form.setValue('remove_key', false); }} />
                    {fieldState.error && <span id="image-key-error" className="sr-only">{fieldState.error.message}</span>}
                  </Field>
                )} />}
              </div>

              <Controller name="allow_mcp" control={form.control} render={({ field }) => (
                <Field orientation="horizontal" className="min-h-9 border-t border-line pt-4">
                  <FieldLabel htmlFor="image-mcp" className="flex-1 text-[13px] font-medium text-foreground">Allow external MCP clients</FieldLabel>
                  <Switch id="image-mcp" name={field.name} checked={field.value} onCheckedChange={(checked) => {
                    field.onChange(checked);
                    if (checked) toast.warning('External MCP clients can use this provider’s image credits after you save.');
                  }} />
                </Field>
              )} />
            </FieldGroup>
          </fieldset>
          </div>
          <footer className="flex shrink-0 justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="ghost" className="h-9" disabled={busy} onClick={closeDialog}>Cancel</Button>
            <Button type="submit" className="h-9 min-w-20" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  </section>;
}
