import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  aiGetProvider,
  aiSetProvider,
  chatgptAcknowledgePlan,
  chatgptBeginLogin,
  chatgptCancelLogin,
  chatgptLogout,
  chatgptModels,
  chatgptOpenLogin,
  chatgptSelectAccount,
  chatgptStatus,
  type AiProvider,
  type AiProviderConfig,
  type ChatgptModel,
  type ChatgptStatus,
} from './chatgpt-ipc';

type Action = 'provider' | 'login' | 'account' | 'model' | 'refresh' | 'logout' | 'notice' | 'link';
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useAiProviderSettings(onProviderChange: (provider: AiProvider) => void) {
  const [config, setConfig] = useState<AiProviderConfig | null>(null);
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const [status, setStatus] = useState<ChatgptStatus | null>(null);
  const [models, setModels] = useState<ChatgptModel[]>([]);
  const [action, setAction] = useState<Action | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const operation = useRef(false);
  const request = useRef(0);
  const statusRef = useRef<ChatgptStatus | null>(null);
  const pending = status?.login != null;
  const account = status?.accounts.find((account) => account.id === status.active_id);

  const refresh = useCallback(async (forceModels = true) => {
    const current = ++request.current;
    const next = await chatgptStatus();
    if (!mounted.current || current !== request.current) return;
    const previous = statusRef.current;
    statusRef.current = next;
    setStatus(next);
    const active = next.accounts.find((account) => account.id === next.active_id);
    const accountChanged = previous?.active_id !== next.active_id;
    if (accountChanged || !active?.connected || !active.plan_enabled) {
      setModels([]);
      setLoadingModels(false);
    }
    if (
      active?.connected &&
      active.plan_enabled &&
      !next.login &&
      (forceModels || accountChanged || previous?.login)
    ) {
      setLoadingModels(true);
      try {
        const available = await chatgptModels();
        if (mounted.current && current === request.current) setModels(available);
      } catch (error) {
        if (mounted.current && current === request.current) throw error;
      } finally {
        if (mounted.current && current === request.current) setLoadingModels(false);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    aiGetProvider()
      .then(async (value) => {
        if (!active) return;
        setConfig(value);
        setModelDraft(value.chatgpt_model);
        onProviderChange(value.provider);
        if (value.provider === 'chatgpt') await refresh();
      })
      .catch((error) => {
        if (active) setError(errorText(error));
      });
    return () => {
      active = false;
      mounted.current = false;
      request.current += 1;
    };
  }, [onProviderChange, refresh]);

  useEffect(() => {
    if (!pending || action) return;
    let checking = false;
    const timer = window.setInterval(() => {
      if (checking) return;
      checking = true;
      void refresh(false)
        .catch((error) => {
          if (mounted.current) setError(errorText(error));
        })
        .finally(() => {
          checking = false;
        });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [pending, action, refresh]);

  const run = async (action: Action, work: () => Promise<void>) => {
    if (operation.current) return false;
    operation.current = true;
    setAction(action);
    setError('');
    try {
      await work();
      return true;
    } catch (error) {
      if (mounted.current) setError(errorText(error));
      return false;
    } finally {
      operation.current = false;
      if (mounted.current) setAction(null);
    }
  };

  const selectProvider = (provider: AiProvider) =>
    run('provider', async () => {
      if (!config || config.provider === provider) return;
      const next = await aiSetProvider({ ...config, provider });
      request.current += 1;
      setLoadingModels(false);
      setConfig(next);
      setModelDraft(next.chatgpt_model);
      onProviderChange(next.provider);
      if (provider === 'chatgpt') {
        statusRef.current = null;
        setStatus(null);
        setModels([]);
        await refresh();
      }
    });

  const login = (newAccount = false, enablePlan = false) =>
    run('login', async () => {
      const next = await chatgptBeginLogin(
        newAccount ? null : (status?.active_id ?? null),
        enablePlan,
        newAccount,
      );
      await refresh(false);
      try {
        await chatgptOpenLogin(next.id);
      } catch {
        toast.info('Use Open browser or Copy link to finish signing in.');
      }
    });

  const signOut = () =>
    run('logout', async () => {
      if (!account) return;
      const warning = await chatgptLogout(account.id);
      if (warning) toast.warning(warning);
      else toast.success('Signed out of ChatGPT');
      await refresh(false);
    });

  return {
    config,
    modelDraft,
    setModelDraft,
    status,
    models,
    action,
    loadingModels,
    error,
    account,
    pending,
    busy: action !== null,
    loadingAccount: config?.provider === 'chatgpt' && status === null && !error,
    modelDirty: config !== null && modelDraft !== config.chatgpt_model,
    selectProvider,
    login,
    signOut,
    run,
    refresh: () => run('refresh', () => refresh()),
    selectAccount: (id: string) =>
      run('account', async () => {
        await chatgptSelectAccount(id);
        await refresh();
      }),
    saveModel: () =>
      run('model', async () => {
        if (!config) return;
        const next = await aiSetProvider({ ...config, chatgpt_model: modelDraft });
        setConfig(next);
        setModelDraft(next.chatgpt_model);
        toast.success('Model updated');
      }),
    cancelLogin: () =>
      run('login', async () => {
        if (status?.login) await chatgptCancelLogin(status.login.id);
        await refresh(false);
      }),
    openLogin: () =>
      run('link', async () => {
        if (status?.login) await chatgptOpenLogin(status.login.id);
      }),
    copyLogin: () =>
      run('link', async () => {
        if (status?.login) {
          await navigator.clipboard.writeText(status.login.url);
          toast.success('Sign-in link copied');
        }
      }),
    acknowledge: () =>
      run('notice', async () => {
        await chatgptAcknowledgePlan();
        await refresh(false);
      }),
  };
}
