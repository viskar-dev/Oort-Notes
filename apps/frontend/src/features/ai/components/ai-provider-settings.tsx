import { useState } from 'react';
import {
  ArrowUpRight,
  CircleUserRound,
  Copy,
  ExternalLink,
  LoaderCircle,
  LogOut,
  MoreHorizontal,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { ConfirmAlertDialog } from '@/components/global/common/ConfirmAlertDialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { chatgptOpenUsage, type AiProvider } from '../chatgpt-ipc';
import { useAiProviderSettings } from '../use-ai-provider-settings';
import { AI_BUTTON, AI_ICON_BUTTON, AI_INPUT, AI_PRIMARY } from './ai-settings-styles';

const DEFAULT_MODEL = '__account_default__';

export function AiProviderSettings({
  onProviderChange,
}: {
  onProviderChange: (provider: AiProvider) => void;
}) {
  const ai = useAiProviderSettings(onProviderChange);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const connected = ai.account?.connected === true;
  const canUsePlan = connected && ai.account?.plan_enabled === true;
  const accounts = ai.status?.accounts ?? [];
  const modelItems: Record<string, string> = {
    [DEFAULT_MODEL]: 'Account default',
    ...Object.fromEntries(ai.models.map((model) => [model.id, model.name])),
  };
  if (ai.modelDraft && !modelItems[ai.modelDraft])
    modelItems[ai.modelDraft] = `${ai.modelDraft} (unavailable)`;
  const accountItems = Object.fromEntries(
    accounts.map((account) => [
      account.id,
      `${account.label}${account.connected ? '' : ' · signed out'}`,
    ]),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <label htmlFor="assistant-provider" className="text-sm font-medium text-ink">
            Assistant
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            Choose the connection for canvas chat.
          </p>
        </div>
        <Select
          items={{ chatgpt: 'ChatGPT account', api: 'API key' }}
          value={ai.config?.provider ?? null}
          disabled={ai.busy || ai.pending || !ai.config}
          onValueChange={(value) => {
            if (value) void ai.selectProvider(value as AiProvider);
          }}
        >
          <SelectTrigger id="assistant-provider" className="h-9 w-full sm:w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="chatgpt">ChatGPT account</SelectItem>
            <SelectItem value="api">API key</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {ai.config?.provider === 'chatgpt' && (
        <section aria-label="ChatGPT connection" className="border-t border-white/[0.06] pt-4">
          <div className="flex items-center gap-3">
            <div className="shrink-0">
              <CircleUserRound className="h-[18px] w-[18px] text-fg-2" strokeWidth={1.5} />
            </div>
            <div className="min-w-0 flex-1">
              <h2
                className="truncate text-sm font-medium text-ink"
                title={ai.account?.email ?? 'ChatGPT account'}
              >
                {connected ? (ai.account?.email ?? 'ChatGPT account') : 'Connect ChatGPT'}
              </h2>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                {ai.loadingAccount || ai.pending ? (
                  <LoaderCircle className="h-3 w-3 animate-spin" />
                ) : (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${canUsePlan ? 'bg-emerald-500' : 'bg-fg-3'}`}
                  />
                )}
                {ai.loadingAccount
                  ? 'Checking account…'
                  : ai.pending
                    ? 'Sign-in in progress'
                    : canUsePlan
                      ? 'Connected'
                      : connected
                        ? 'Plan access not enabled'
                        : 'Not connected'}
              </p>
            </div>
            {!ai.pending && ai.status && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      className={AI_ICON_BUTTON}
                      aria-label="ChatGPT account options"
                      disabled={ai.busy}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  }
                />
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onClick={() => void ai.login(true)}>
                    <Plus />
                    Add another account
                  </DropdownMenuItem>
                  {connected && (
                    <DropdownMenuItem onClick={() => void ai.login()}>
                      <ExternalLink />
                      Sign in again
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => void ai.refresh()}>
                    <RefreshCw />
                    Refresh connection
                  </DropdownMenuItem>
                  {connected && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setConfirmSignOut(true)}
                      >
                        <LogOut />
                        Sign out
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {accounts.length > 1 && (
            <div className="pt-4">
              <label
                htmlFor="chatgpt-account"
                className="mb-1.5 block text-xs text-muted-foreground"
              >
                Account
              </label>
              <Select
                items={accountItems}
                value={ai.status?.active_id ?? null}
                disabled={ai.busy || ai.pending}
                onValueChange={(id) => {
                  if (id) void ai.selectAccount(String(id));
                }}
              >
                <SelectTrigger id="chatgpt-account" className="h-9 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {accountItems[account.id]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {ai.status?.login ? (
            <div className="pt-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-[13px] font-medium text-ink">Check your browser</h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Finish signing in on OpenAI. Oort will connect automatically.
                  </p>
                </div>
                <button
                  className={AI_BUTTON}
                  disabled={ai.busy}
                  onClick={() => void ai.cancelLogin()}
                >
                  Cancel
                </button>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  className={AI_PRIMARY}
                  disabled={ai.busy}
                  onClick={() => void ai.openLogin()}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open browser
                </button>
                <button
                  className={AI_BUTTON}
                  disabled={ai.busy}
                  onClick={() => void ai.copyLogin()}
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy link
                </button>
              </div>
              <details className="mt-3 text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer hover:text-ink">Show sign-in link</summary>
                <input
                  className={`${AI_INPUT} mt-2 font-mono text-xs`}
                  aria-label="ChatGPT sign-in link"
                  readOnly
                  value={ai.status.login.url}
                />
                <p className="mt-2">
                  Expires at {new Date(ai.status.login.expires_at * 1000).toLocaleTimeString()}.
                  Keep this link private.
                </p>
              </details>
            </div>
          ) : (
            !canUsePlan &&
            ai.status && (
              <div className="pt-4">
                <p className="mb-4 text-[13px] leading-relaxed text-muted-foreground">
                  {connected
                    ? 'Allow Oort to use eligible requests from your ChatGPT plan, or choose an API key instead.'
                    : 'Sign in securely in your browser. No API key or extra installation needed.'}
                </p>
                <button
                  data-oai-siwc-button
                  className={AI_PRIMARY}
                  disabled={ai.busy}
                  onClick={() => void ai.login(false, connected && !ai.account?.plan_enabled)}
                >
                  {ai.action === 'login' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                  {connected ? 'Enable ChatGPT plan use' : 'Continue with ChatGPT'}
                </button>
              </div>
            )
          )}

          {canUsePlan && !ai.pending && (
            <div className="pt-4">
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="chatgpt-model" className="text-xs font-medium text-fg-2">
                  Model
                </label>
                <button
                  className={`${AI_ICON_BUTTON} h-6 w-6`}
                  aria-label="Refresh ChatGPT models"
                  title="Refresh models"
                  disabled={ai.busy || ai.loadingModels}
                  onClick={() => void ai.refresh()}
                >
                  <RefreshCw className={`h-3 w-3 ${ai.loadingModels ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  items={modelItems}
                  value={ai.modelDraft ?? DEFAULT_MODEL}
                  disabled={ai.busy || ai.loadingModels}
                  onValueChange={(value) => {
                    if (value) ai.setModelDraft(value === DEFAULT_MODEL ? null : String(value));
                  }}
                >
                  <SelectTrigger id="chatgpt-model" className="h-9 w-full min-w-0 flex-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(modelItems).map(([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {ai.modelDirty && (
                  <button
                    className={AI_PRIMARY}
                    disabled={ai.busy || ai.loadingModels}
                    onClick={() => void ai.saveModel()}
                  >
                    {ai.action === 'model' ? 'Saving…' : 'Save'}
                  </button>
                )}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  Using ChatGPT plan · account limits apply
                </span>
                <button
                  className="inline-flex items-center gap-1 text-fg-2 hover:text-ink"
                  onClick={() => void ai.run('link', chatgptOpenUsage)}
                >
                  Manage usage
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
          {ai.status?.error && (
            <p
              role="alert"
              className="break-words border-t border-destructive/10 bg-destructive/[0.04] px-4 py-3 text-xs leading-relaxed text-destructive sm:px-5"
            >
              {ai.status.error}
            </p>
          )}
        </section>
      )}

      {!ai.config && !ai.error && (
        <p className="text-xs text-muted-foreground" role="status">
          Loading AI preferences…
        </p>
      )}
      {ai.error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-destructive/15 bg-destructive/[0.04] px-4 py-3"
        >
          <p className="min-w-0 flex-1 break-words text-xs leading-relaxed text-destructive">
            {ai.error}
          </p>
          {ai.config?.provider === 'chatgpt' && (
            <button className={AI_BUTTON} disabled={ai.busy} onClick={() => void ai.refresh()}>
              Retry
            </button>
          )}
        </div>
      )}

      <ConfirmAlertDialog
        open={confirmSignOut}
        onOpenChange={setConfirmSignOut}
        title="Sign out of ChatGPT?"
        description="Oort will stop using this account. Your notes and other saved accounts won't be affected."
        confirmLabel="Sign out"
        disabled={ai.busy}
        keepOpen
        confirmBusyLabel={ai.action === 'logout' ? 'Signing out…' : undefined}
        onConfirm={() => void ai.signOut().finally(() => setConfirmSignOut(false))}
      />
      <Dialog
        open={ai.status?.notice_pending === true && ai.config?.provider === 'chatgpt'}
        onOpenChange={(open) => {
          if (!open) void ai.acknowledge();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>You're using your ChatGPT plan</DialogTitle>
            <DialogDescription>
              Eligible requests in Oort count toward your ChatGPT plan and account limits. You can
              review and manage app usage in ChatGPT settings.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <button className={AI_BUTTON} onClick={() => void ai.run('link', chatgptOpenUsage)}>
              Manage usage
            </button>
            <button className={AI_PRIMARY} disabled={ai.busy} onClick={() => void ai.acknowledge()}>
              Got it
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
