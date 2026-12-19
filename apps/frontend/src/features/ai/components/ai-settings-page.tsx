import { useEffect, useState } from 'react';
import { Check, KeyRound, LoaderCircle } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { SettingsLayout } from '@/components/layout/settings-layout';
import { ConfirmAlertDialog } from '@/components/global/common/ConfirmAlertDialog';
import { aiClearKey, aiGetConfig, aiHasKey, aiSetConfig, aiSetKey } from '../ai-ipc';
import { normPolicy, useAiPolicyStore, type AiDestructivePolicy } from '../policy-store';
import type { AiProvider } from '../chatgpt-ipc';
import { AiProviderSettings } from './ai-provider-settings';
import { AiMcpSettings } from './ai-mcp-settings';
import { AiImageSettings } from './ai-image-settings';
import { AI_BUTTON, AI_INPUT, AI_PRIMARY } from './ai-settings-styles';

interface Config {
  base_url: string;
  model: string;
  destructive_policy: AiDestructivePolicy;
}
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function AiSettingsPage() {
  const tauri = isTauri();
  const [provider, setProvider] = useState<AiProvider | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [saved, setSaved] = useState<Config | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [keyAction, setKeyAction] = useState<'store' | 'remove' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const apiDirty =
    config !== null &&
    saved !== null &&
    (config.base_url !== saved.base_url || config.model !== saved.model);
  const policyDirty =
    config !== null && saved !== null && config.destructive_policy !== saved.destructive_policy;

  useEffect(() => {
    if (!tauri) return;
    let active = true;
    void (async () => {
      try {
        const [config, hasKey] = await Promise.all([aiGetConfig(), aiHasKey()]);
        if (!active) return;
        const next = { ...config, destructive_policy: normPolicy(config.destructive_policy) };
        setConfig(next);
        setSaved(next);
        setHasKey(hasKey);
        useAiPolicyStore.getState().set(next.destructive_policy);
      } catch (error) {
        if (active) setError(errorText(error));
      }
    })();
    return () => {
      active = false;
    };
  }, [tauri]);

  async function saveConfig(section: 'api' | 'policy') {
    if (!config || !saved || saving) return;
    const next =
      section === 'api'
        ? {
            base_url: config.base_url.trim(),
            model: config.model.trim(),
            destructive_policy: saved.destructive_policy,
          }
        : { ...saved, destructive_policy: normPolicy(config.destructive_policy) };
    setSaving(true);
    setError('');
    try {
      await aiSetConfig(next.base_url, next.model, next.destructive_policy);
      setSaved(next);
      setConfig(
        section === 'api'
          ? { ...next, destructive_policy: config.destructive_policy }
          : { ...config, destructive_policy: next.destructive_policy },
      );
      useAiPolicyStore.getState().set(next.destructive_policy);
      toast.success(section === 'api' ? 'API settings updated' : 'Permissions updated');
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function storeKey() {
    const key = keyDraft.trim();
    if (!key || keyAction) return;
    setKeyAction('store');
    setError('');
    try {
      await aiSetKey(key);
      setKeyDraft('');
      setHasKey(true);
      setReplacing(false);
      toast.success('API key stored securely');
    } catch (error) {
      setError(errorText(error));
    } finally {
      setKeyAction(null);
    }
  }

  async function removeKey() {
    if (keyAction) return;
    setKeyAction('remove');
    setError('');
    try {
      await aiClearKey();
      setHasKey(false);
      setKeyDraft('');
      setReplacing(false);
      setConfirmRemove(false);
      toast.success('API key removed');
    } catch (error) {
      setError(errorText(error));
      setConfirmRemove(false);
    } finally {
      setKeyAction(null);
    }
  }

  return (
    <SettingsLayout section="ai">
      <div className="w-full max-w-[640px] pb-16">
        <header>
          <h1 className="text-xl font-semibold text-ink">AI</h1>
          <p className="mt-1.5 text-[13px] text-muted-foreground">
            Connect your assistant and optional image tools.
          </p>
        </header>
        {!tauri ? (
          <p className="mt-8 text-[13px] text-muted-foreground">Available in the desktop app.</p>
        ) : (
          <div className="mt-8 space-y-5">
            <AiProviderSettings onProviderChange={setProvider} />

            {provider === 'api' && (
              <section
                className="border-t border-white/[0.06] pt-5"
                aria-labelledby="api-connection-title"
              >
                <div className="flex items-center gap-3">
                  <div className="shrink-0">
                    <KeyRound className="h-[18px] w-[18px] text-fg-2" strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 id="api-connection-title" className="text-sm font-medium text-ink">
                      API connection
                    </h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      OpenAI or another compatible provider
                    </p>
                  </div>
                  {hasKey && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-400">
                      <Check className="h-3 w-3" />
                      Key saved
                    </span>
                  )}
                </div>
                {config ? (
                  <>
                    <div className="pt-5">
                      <label
                        htmlFor="ai-api-key"
                        className="mb-2 block text-xs font-medium text-fg-2"
                      >
                        API key
                      </label>
                      {hasKey && !replacing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <div
                            aria-label="API key is stored"
                            className={`${AI_INPUT} flex min-w-24 flex-1 select-none items-center font-mono text-xs tracking-[3px] text-muted-foreground`}
                          >
                            ••••••••••••
                          </div>
                          <button className={AI_BUTTON} onClick={() => setReplacing(true)}>
                            Replace
                          </button>
                          <button
                            className={`${AI_BUTTON} hover:text-destructive`}
                            onClick={() => setConfirmRemove(true)}
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <form
                          className="flex flex-col gap-2 sm:flex-row"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void storeKey();
                          }}
                        >
                          <input
                            id="ai-api-key"
                            type="password"
                            autoComplete="off"
                            autoFocus={replacing}
                            value={keyDraft}
                            disabled={keyAction !== null}
                            onChange={(event) => setKeyDraft(event.target.value)}
                            className={AI_INPUT}
                            placeholder={
                              replacing
                                ? 'Enter a replacement API key'
                                : 'Enter your provider API key'
                            }
                          />
                          <div className="flex justify-end gap-1">
                            {hasKey && (
                              <button
                                type="button"
                                className={AI_BUTTON}
                                disabled={keyAction !== null}
                                onClick={() => {
                                  setReplacing(false);
                                  setKeyDraft('');
                                }}
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              className={AI_PRIMARY}
                              disabled={!keyDraft.trim() || keyAction !== null}
                            >
                              {keyAction === 'store' ? (
                                <>
                                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                                  Storing…
                                </>
                              ) : (
                                'Store key'
                              )}
                            </button>
                          </div>
                        </form>
                      )}
                      <p className="mt-2 text-xs text-muted-foreground">
                        Stored in your OS keychain. Never included in notes or exports.
                      </p>
                    </div>
                    <div className="space-y-4 pt-4">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[3fr_2fr]">
                        <label className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs font-medium text-fg-2">Base URL</span>
                          <input
                            className={AI_INPUT}
                            value={config.base_url}
                            disabled={saving}
                            onChange={(event) =>
                              setConfig({ ...config, base_url: event.target.value })
                            }
                            placeholder="https://api.openai.com/v1"
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs font-medium text-fg-2">Model</span>
                          <input
                            className={AI_INPUT}
                            value={config.model}
                            disabled={saving}
                            onChange={(event) =>
                              setConfig({ ...config, model: event.target.value })
                            }
                            placeholder="gpt-4o-mini"
                          />
                        </label>
                      </div>
                      {apiDirty && (
                        <div className="flex justify-end">
                          <button
                            className={AI_PRIMARY}
                            disabled={saving || !config.base_url.trim() || !config.model.trim()}
                            onClick={() => void saveConfig('api')}
                          >
                            {saving ? 'Saving…' : 'Save API settings'}
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <p
                    className="border-t border-white/[0.06] px-5 py-4 text-xs text-muted-foreground"
                    role="status"
                  >
                    Loading API settings…
                  </p>
                )}
              </section>
            )}

            <AiImageSettings />
            <AiMcpSettings
              policy={config?.destructive_policy ?? 'ask'}
              policyDirty={policyDirty}
              loading={!config}
              saving={saving}
              onPolicyChange={(policy) => {
                if (config) setConfig({ ...config, destructive_policy: normPolicy(policy) });
              }}
              onSavePolicy={() => saveConfig('policy')}
            />
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-destructive/15 bg-destructive/[0.04] px-4 py-3 text-xs leading-relaxed text-destructive"
          >
            {error}
          </p>
        )}
      </div>
      <ConfirmAlertDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove your API key?"
        description="The API-key connection will stop working until you store another key. Your ChatGPT sign-in and notes won't be affected."
        confirmLabel="Remove key"
        keepOpen
        disabled={keyAction !== null}
        confirmBusyLabel={keyAction === 'remove' ? 'Removing…' : undefined}
        onConfirm={() => void removeKey()}
      />
    </SettingsLayout>
  );
}
